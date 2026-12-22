// Brings the chats the user already has with Claude into Atelier:
//   - Claude Code sessions on this computer (terminal, VS Code, Claude Desktop's
//     Code tab), found through the SDK and continued with their own session id;
//   - claude.ai chats and projects from a data export the user downloaded.
// Nothing here ever changes Claude Code's own files.
import { listSessions } from '@anthropic-ai/claude-agent-sdk';
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ExportImport, LocalScan } from '../shared/types.js';
import { makeTitle } from './agent.js';
import { exportedMessages, readExport, type ExportedProject } from './claudeAiExport.js';
import { isInside } from './claudeConfig.js';
import type { Store } from './db.js';
import { readSession, sessionFile } from './transcripts.js';

export interface HistoryPaths {
  /** Atelier's own data: sessions that ran in there are not projects */
  userData: string;
  /** where folders for claude.ai projects are created */
  projects: string;
}

export class History {
  private scanning: Promise<LocalScan> | null = null;
  private loading = new Map<string, Promise<void>>();

  constructor(
    private store: Store,
    private paths: HistoryPaths,
  ) {}

  /** Adds new local Claude Code sessions to the chat list. Their messages are read when a chat is opened. */
  scanLocal(): Promise<LocalScan> {
    this.scanning ??= this.doScan().finally(() => (this.scanning = null));
    return this.scanning;
  }

  private async doScan(): Promise<LocalScan> {
    // without programmatic sessions: those are Atelier's own chats and scripts
    const sessions = await listSessions({ includeProgrammatic: false });
    const own = new Set(this.store.listConversations().map((c) => c.sessionId));
    const folders = new Map<string, string | null>();
    const res: LocalScan = { total: 0, added: 0, updated: [] };
    this.store.transaction(() => {
      for (const s of sessions) {
        if (s.archived) continue;
        const title = makeTitle(s.summary || s.firstPrompt || '') || 'Untitled chat';
        const known = this.store.importedAs('claude-code', s.sessionId);
        if (known) {
          const conv = this.store.getConversation(known);
          const info = this.store.importInfo(known);
          if (!conv) continue; // deleted in Atelier
          res.total++;
          if (!info || info.continued || info.externalId !== s.sessionId || s.lastModified <= conv.updatedAt) continue;
          if (conv.title === info.title && title !== info.title) {
            this.store.updateConversation(known, { title });
            this.store.setImportInfo(known, { ...info, title });
          }
          this.store.setConversationDate(known, s.lastModified);
          res.updated.push(known);
          continue;
        }
        if (own.has(s.sessionId)) continue;
        let folder: string | null = null;
        if (s.cwd) {
          if (!folders.has(s.cwd)) folders.set(s.cwd, realFolder(s.cwd));
          folder = folders.get(s.cwd)!;
        }
        if (folder && isInside(this.paths.userData, folder)) folder = null;
        if (folder && this.store.wasProjectRemoved(folder)) continue;
        // a folder that is gone cannot be a project; the chat itself still works
        const projectId = folder ? this.store.importProject(folder, path.basename(folder) || folder, s.lastModified).id : null;
        this.store.importConversation(
          { title, projectId, sessionId: s.sessionId, createdAt: s.createdAt ?? s.lastModified, updatedAt: s.lastModified },
          { source: 'claude-code', externalId: s.sessionId, title, loaded: null, continued: false },
        );
        res.total++;
        res.added++;
      }
    });
    return res;
  }

  /** Reads the messages of a local session, or reads them again when it went on outside Atelier. */
  load(conversationId: string): Promise<void> {
    let p = this.loading.get(conversationId);
    if (!p) {
      p = this.doLoad(conversationId).finally(() => this.loading.delete(conversationId));
      this.loading.set(conversationId, p);
    }
    return p;
  }

  private async doLoad(conversationId: string) {
    const info = this.store.importInfo(conversationId);
    if (!info || info.source !== 'claude-code' || info.continued) return;
    const file = sessionFile(info.externalId);
    const version = file ? statSync(file).mtimeMs : 0;
    if (info.loaded === version || (info.loaded !== null && !file)) return;
    const conv = this.store.getConversation(conversationId);
    if (!conv) return;
    const cwd = (conv.projectId && this.store.getProject(conv.projectId)?.path) || path.dirname(file ?? this.paths.userData);
    const messages = await readSession(conversationId, info.externalId, file, cwd);
    if (!messages.length) throw new Error('Claude Code no longer has the messages of this chat.');
    // it may have been deleted or continued while the file was read
    const now = this.store.importInfo(conversationId);
    if (!now || now.continued) return;
    this.store.transaction(() => {
      this.store.replaceMessages(conversationId, messages);
      this.store.setImportInfo(conversationId, { ...now, loaded: version });
    });
  }

  /** Before a message is sent: from now on Atelier's own history of this chat counts. */
  async beforeSend(conversationId: string) {
    const info = this.store.importInfo(conversationId);
    if (!info || info.continued) return;
    if (info.source === 'claude-code' && info.loaded === null) await this.load(conversationId);
    this.store.setImportInfo(conversationId, { ...(this.store.importInfo(conversationId) ?? info), continued: true });
  }

  /** `confirm` is asked before folders for claude.ai projects are created. */
  async importExport(files: string[], confirm: (chats: number, projects: string[], folder: string) => Promise<boolean>): Promise<ExportImport> {
    const data = readExport(files);
    const projectKey = (uuid: string) => `importedProject:${uuid}`;
    const fresh = data.projects.filter((p) => !this.store.getKv(projectKey(p.uuid)));
    if (fresh.length && !(await confirm(data.chats.length, fresh.map((p) => p.name), this.paths.projects))) return { cancelled: true, added: 0, updated: [], unchanged: 0, empty: 0, projects: 0 };

    const res: ExportImport = { cancelled: false, added: 0, updated: [], unchanged: 0, empty: data.empty, projects: 0 };
    const newest = new Map<string, number>();
    for (const c of data.chats) if (c.projectUuid) newest.set(c.projectUuid, Math.max(newest.get(c.projectUuid) ?? 0, c.updatedAt));
    for (const p of fresh) {
      const folder = createProjectFolder(this.paths.projects, p);
      const made = this.store.importProject(folder, p.name, newest.get(p.uuid) || Date.now());
      this.store.setKv(projectKey(p.uuid), made.id);
      res.projects++;
    }
    this.store.transaction(() => {
      for (const c of data.chats) {
        const known = this.store.importedAs('claude.ai', c.uuid);
        const info = known ? this.store.importInfo(known) : null;
        if (known && (!info || info.continued || (info.loaded ?? 0) >= c.updatedAt)) {
          res.unchanged++;
          continue;
        }
        const first = c.raw.find((m) => m.sender === 'human');
        const title = makeTitle(c.name || (typeof first?.text === 'string' ? first.text : '')) || 'Untitled chat';
        if (known && info) {
          this.store.replaceMessages(known, exportedMessages(known, c));
          if (this.store.getConversation(known)?.title === info.title) this.store.updateConversation(known, { title });
          this.store.setConversationDate(known, c.updatedAt);
          this.store.setImportInfo(known, { ...info, title, loaded: c.updatedAt });
          res.updated.push(known);
          continue;
        }
        const pid = c.projectUuid ? this.store.getKv(projectKey(c.projectUuid)) : null;
        const conv = this.store.importConversation(
          { title, projectId: pid && this.store.getProject(pid) ? pid : null, sessionId: null, createdAt: c.createdAt || c.updatedAt, updatedAt: c.updatedAt },
          { source: 'claude.ai', externalId: c.uuid, title, loaded: c.updatedAt, continued: false },
        );
        this.store.replaceMessages(conv.id, exportedMessages(conv.id, c));
        res.added++;
      }
    });
    return res;
  }
}

/** The real path of a folder in the spelling Atelier uses for projects, or null when it is gone. */
function realFolder(p: string): string | null {
  if (!path.isAbsolute(p)) return null;
  try {
    const real = realpathSync.native(p);
    if (!statSync(real).isDirectory()) return null;
    return real.replace(/^[a-z]:/, (d) => d.toUpperCase());
  } catch {
    return null;
  }
}

/** A file or folder name that is valid on Windows and cannot leave its folder. */
export function safeFileName(name: string, fallback: string): string {
  const s = name
     
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .slice(0, 80)
    .replace(/^[. ]+|[. ]+$/g, '');
  if (!s) return fallback;
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(s) ? `_${s}` : s;
}

/** claude.ai projects have no folder. Atelier's do, so each gets one, with its instructions as CLAUDE.md. */
function createProjectFolder(root: string, p: ExportedProject): string {
  const free = (dir: string, name: string) => {
    const { name: stem, ext } = path.parse(name);
    let f = path.join(dir, name);
    for (let i = 2; existsSync(f); i++) f = path.join(dir, `${stem} (${i})${ext}`);
    return f;
  };
  mkdirSync(root, { recursive: true });
  const folder = free(root, safeFileName(p.name, 'Project'));
  mkdirSync(folder);
  const intro = [`# ${p.name}`, p.description, p.instructions].filter(Boolean).join('\n\n');
  writeFileSync(path.join(folder, 'CLAUDE.md'), `${intro}\n`, { flag: 'wx' });
  if (p.docs.length) {
    const docs = path.join(folder, 'knowledge');
    mkdirSync(docs);
    for (const d of p.docs) writeFileSync(free(docs, safeFileName(d.name, 'document.txt')), d.content, { flag: 'wx' });
  }
  return realFolder(folder) ?? folder;
}
