// Local persistence with Node's built-in SQLite (no native module to rebuild).
// Stores conversations, messages, projects and settings. Never credentials.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type {
  AppSettings,
  ChatMessage,
  Conversation,
  Project,
  SearchHit,
} from '../shared/types.js';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  sendWithEnter: true,
  model: null,
  effort: 'default',
  permissionMode: 'default',
  policies: { fileEdits: 'ask', terminal: 'ask', network: 'ask', other: 'ask' },
  authMode: 'subscription',
  sidebarCollapsed: false,
  notifications: true,
  claudeAiConnectors: true,
  disabledConnectors: [],
  mascotMotion: 'system',
};

type Row = Record<string, unknown>;

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

/**
 * Schema migrations, applied in order, each in its own transaction together
 * with `PRAGMA user_version`. Never edit a shipped migration; add a new one.
 *
 * Version 1 is the schema every Atelier build up to and including 0.1.0 created
 * (with CREATE … IF NOT EXISTS and no version number), so it is safe to run on
 * those databases: it only creates what is missing.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'baseline schema',
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL, last_opened_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY, title TEXT NOT NULL,
          project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
          session_id TEXT, starred INTEGER NOT NULL DEFAULT 0, model TEXT,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          role TEXT NOT NULL, blocks TEXT NOT NULL, attachments TEXT,
          sdk_uuid TEXT, error TEXT, meta TEXT, created_at INTEGER NOT NULL,
          seq INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, seq);
        CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `),
  },
];

export class DatabaseTooNewError extends Error {
  constructor(
    public found: number,
    public supported: number,
  ) {
    super(`This data was saved by a newer version of Atelier (schema ${found}; this version knows up to ${supported}). Please install the newer version again. Your data was not changed.`);
  }
}

/**
 * Brings the database to the newest schema. A database from a newer app
 * version is refused untouched. Before changing a database that already holds
 * data, a copy is written next to it (`<file>.backup-v<old>`). A failing
 * migration is rolled back, so the file stays at the last good version.
 */
export function migrate(db: DatabaseSync, file: string | null, migrations: Migration[] = MIGRATIONS): { from: number; to: number; backup: string | null } {
  const current = Number((db.prepare('PRAGMA user_version').get() as Row).user_version ?? 0);
  const latest = migrations.reduce((m, x) => Math.max(m, x.version), 0);
  if (current > latest) throw new DatabaseTooNewError(current, latest);
  const pending = migrations.filter((m) => m.version > current).sort((a, b) => a.version - b.version);
  if (!pending.length) return { from: current, to: current, backup: null };
  let backup: string | null = null;
  const hasData = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (file && file !== ':memory:' && hasData) {
    backup = `${file}.backup-v${current}`;
    if (!existsSync(backup)) db.prepare('VACUUM INTO ?').run(backup);
  }
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      m.up(db);
      db.exec(`PRAGMA user_version = ${Math.trunc(m.version)}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Database update ${m.version} (${m.name}) failed and was rolled back: ${(e as Error).message}`, { cause: e });
    }
  }
  return { from: current, to: latest, backup };
}

export class Store {
  private db: DatabaseSync;
  readonly migration: { from: number; to: number; backup: string | null };

  constructor(file: string, migrations: Migration[] = MIGRATIONS) {
    this.db = new DatabaseSync(file);
    // SQLite's LIKE ignores case only for ASCII; this also matches Ä/ä, É/é …
    this.db.function('contains_text', { deterministic: true }, (hay, needle) => (typeof hay === 'string' && foldCase(hay).includes(String(needle)) ? 1 : 0));
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      this.migration = migrate(this.db, file, migrations);
    } catch (e) {
      this.db.close();
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  // ---------- settings ----------
  getSettings(): AppSettings {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get('settings') as Row | undefined;
    if (!row) return structuredClone(DEFAULT_SETTINGS);
    try {
      const parsed = JSON.parse(String(row.value));
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        policies: { ...DEFAULT_SETTINGS.policies, ...(parsed.policies ?? {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  saveSettings(s: AppSettings) {
    this.setKv('settings', JSON.stringify(s));
  }

  getKv(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  setKv(key: string, value: string) {
    this.db
      .prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  deleteKv(key: string) {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }

  // ---------- projects ----------
  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY last_opened_at DESC').all() as Row[]).map(toProject);
  }

  getProject(id: string): Project | null {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  upsertProject(path: string, name: string): Project {
    const existing = this.db.prepare('SELECT * FROM projects WHERE path = ?').get(path) as Row | undefined;
    const now = Date.now();
    this.deleteKv(removedProjectKey(path));
    if (existing) {
      this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(now, String(existing.id));
      return { ...toProject(existing), lastOpenedAt: now };
    }
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO projects(id, name, path, created_at, last_opened_at) VALUES(?, ?, ?, ?, ?)')
      .run(id, name, path, now, now);
    return { id, name, path, createdAt: now, lastOpenedAt: now };
  }

  touchProject(id: string) {
    this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(Date.now(), id);
  }

  renameProject(id: string, name: string) {
    this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name, id);
  }

  /** Adds a project found in an import: keeps its own date and does not touch one that is already there. */
  importProject(path: string, name: string, lastOpenedAt: number): Project {
    const p = this.listProjects().find((x) => samePath(x.path, path));
    if (p) return p;
    const id = randomUUID();
    this.db.prepare('INSERT INTO projects(id, name, path, created_at, last_opened_at) VALUES(?, ?, ?, ?, ?)').run(id, name, path, lastOpenedAt, lastOpenedAt);
    return { id, name, path, createdAt: lastOpenedAt, lastOpenedAt };
  }

  /** The user removed this project from Atelier, so importing must not bring it back. */
  wasProjectRemoved(path: string) {
    return this.getKv(removedProjectKey(path)) !== null;
  }

  removeProject(id: string) {
    const p = this.getProject(id);
    if (p) this.setKv(removedProjectKey(p.path), '1');
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  // ---------- conversations ----------
  listConversations(): Conversation[] {
    return (this.db.prepare(`${SELECT_CONVERSATION} ORDER BY c.updated_at DESC`).all() as Row[]).map(toConversation);
  }

  getConversation(id: string): Conversation | null {
    const r = this.db.prepare(`${SELECT_CONVERSATION} WHERE c.id = ?`).get(id) as Row | undefined;
    return r ? toConversation(r) : null;
  }

  createConversation(projectId: string | null): Conversation {
    const now = Date.now();
    const c: Conversation = {
      id: randomUUID(),
      title: 'New chat',
      projectId,
      sessionId: null,
      starred: false,
      model: null,
      permissionMode: null,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        'INSERT INTO conversations(id, title, project_id, session_id, starred, model, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(c.id, c.title, projectId, null, 0, null, now, now);
    return c;
  }

  /** Does not touch updated_at: only messages move a chat up in the list, not renaming or starring it. */
  updateConversation(id: string, patch: Partial<Pick<Conversation, 'title' | 'sessionId' | 'starred' | 'model' | 'projectId' | 'permissionMode'>>) {
    const cur = this.getConversation(id);
    if (!cur) throw new Error('Conversation not found');
    const next = { ...cur, ...patch };
    this.db
      .prepare('UPDATE conversations SET title = ?, project_id = ?, session_id = ?, starred = ?, model = ? WHERE id = ?')
      .run(next.title, next.projectId, next.sessionId, next.starred ? 1 : 0, next.model, id);
    // a forked session is written to disk too; it must not come back as a second chat
    if (patch.sessionId && patch.sessionId !== cur.sessionId) this.setKv(importKey('claude-code', patch.sessionId), id);
    if (patch.permissionMode !== undefined) {
      if (patch.permissionMode) this.setKv(`chatMode:${id}`, patch.permissionMode);
      else this.deleteKv(`chatMode:${id}`);
    }
    return next;
  }

  // ---------- chats that come from outside Atelier ----------
  /**
   * Which chat an outside session or claude.ai chat became. The entry outlives
   * the chat, so a chat the user deleted here is not imported again.
   */
  importedAs(source: ImportSource, externalId: string): string | null {
    return this.getKv(importKey(source, externalId));
  }

  importInfo(conversationId: string): ImportInfo | null {
    const raw = this.getKv(`external:${conversationId}`);
    return raw ? (JSON.parse(raw) as ImportInfo) : null;
  }

  setImportInfo(conversationId: string, info: ImportInfo) {
    this.setKv(`external:${conversationId}`, JSON.stringify(info));
  }

  importConversation(c: { title: string; projectId: string | null; sessionId: string | null; createdAt: number; updatedAt: number }, info: ImportInfo): Conversation {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO conversations(id, title, project_id, session_id, starred, model, created_at, updated_at) VALUES(?, ?, ?, ?, 0, NULL, ?, ?)')
      .run(id, c.title, c.projectId, c.sessionId, c.createdAt, c.updatedAt);
    this.setKv(importKey(info.source, info.externalId), id);
    this.setImportInfo(id, info);
    return this.getConversation(id)!;
  }

  setConversationDate(id: string, updatedAt: number) {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(updatedAt, id);
  }

  /** Replaces the history of an imported chat; its date in the list stays as it is. */
  replaceMessages(conversationId: string, messages: ChatMessage[]) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(conversationId);
      const ins = this.db.prepare(
        'INSERT INTO messages(id, conversation_id, role, blocks, attachments, sdk_uuid, error, meta, created_at, seq) VALUES(?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)',
      );
      messages.forEach((m, i) =>
        ins.run(m.id, conversationId, m.role, JSON.stringify(m.blocks), m.sdkUuid ?? null, m.error ?? null, m.meta ? JSON.stringify(m.meta) : null, m.createdAt, i + 1),
      );
    });
  }

  /** All or nothing; may be nested. */
  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  deleteConversation(id: string) {
    this.deleteKv(`external:${id}`);
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
    this.deleteKv(`chatGrants:${id}`);
    this.deleteKv(`chatMode:${id}`);
  }

  /** Chats whose title or visible text (not tool input or output) contains the query, newest first. */
  searchConversations(query: string): SearchHit[] {
    const needle = foldCase(query.trim());
    if (!needle) return [];
    const rows = this.db
      .prepare(
        `SELECT c.id AS id, c.title AS title,
                (SELECT json_extract(j.value, '$.text')
                 FROM messages m, json_each(CASE WHEN json_valid(m.blocks) THEN m.blocks ELSE '[]' END) j
                 WHERE m.conversation_id = c.id AND json_extract(j.value, '$.type') = 'text'
                   AND contains_text(json_extract(j.value, '$.text'), ?1)
                 ORDER BY m.seq LIMIT 1) AS hit
         FROM conversations c
         WHERE hit IS NOT NULL OR contains_text(c.title, ?1)
         ORDER BY c.updated_at DESC LIMIT 30`,
      )
      .all(needle) as Row[];
    return rows.map((r) => {
      let snippet = '';
      if (r.hit != null) {
        const text = String(r.hit).normalize('NFC');
        const i = Math.max(0, text.toLowerCase().indexOf(needle));
        snippet = (i > 30 ? '…' : '') + text.slice(Math.max(0, i - 30), i + 90).replace(/\s+/g, ' ');
      }
      return { conversationId: String(r.id), title: String(r.title), snippet };
    });
  }

  // ---------- messages ----------
  listMessages(conversationId: string): ChatMessage[] {
    return (
      this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC').all(conversationId) as Row[]
    ).map(toMessage);
  }

  getMessage(id: string): (ChatMessage & { seq: number }) | null {
    const r = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    return r ? { ...toMessage(r), seq: Number(r.seq) } : null;
  }

  saveMessage(m: ChatMessage) {
    const existing = this.db.prepare('SELECT seq FROM messages WHERE id = ?').get(m.id) as Row | undefined;
    const args = [
      JSON.stringify(m.blocks),
      m.attachments ? JSON.stringify(m.attachments) : null,
      m.sdkUuid ?? null,
      m.error ?? null,
      m.meta ? JSON.stringify(m.meta) : null,
    ] as const;
    if (existing) {
      this.db
        .prepare('UPDATE messages SET blocks = ?, attachments = ?, sdk_uuid = ?, error = ?, meta = ? WHERE id = ?')
        .run(...args, m.id);
    } else {
      const max = this.db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE conversation_id = ?')
        .get(m.conversationId) as Row;
      this.db
        .prepare(
          'INSERT INTO messages(blocks, attachments, sdk_uuid, error, meta, id, conversation_id, role, created_at, seq) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(...args, m.id, m.conversationId, m.role, m.createdAt, Number(max.s) + 1);
    }
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), m.conversationId);
  }

  /** Delete the given message and every later message of its conversation. */
  truncateFrom(messageId: string) {
    const m = this.getMessage(messageId);
    if (!m) return;
    this.db.prepare('DELETE FROM messages WHERE conversation_id = ? AND seq >= ?').run(m.conversationId, m.seq);
  }
}

export type ImportSource = 'claude-code' | 'claude.ai';

export interface ImportInfo {
  source: ImportSource;
  /** Claude Code session id, or the uuid of the claude.ai chat */
  externalId: string;
  /** title given by the import, to notice when the user renamed the chat */
  title: string;
  /** version of the source the stored messages were read from; null = not read yet */
  loaded: number | null;
  /** the chat was continued in Atelier: its history now belongs to Atelier and is never replaced */
  continued: boolean;
}

const importKey = (source: ImportSource, externalId: string) => `imported:${source}:${externalId}`;

/** Windows paths differ only in case when they come from different programs (`c:\\` and `C:\\`). */
const normPath = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
const samePath = (a: string, b: string) => normPath(a) === normPath(b);
const removedProjectKey = (p: string) => `removedProject:${normPath(p)}`;

const foldCase = (s: string) => s.normalize('NFC').toLowerCase();

const PERMISSION_MODES = ['default', 'acceptEdits', 'plan'];

// the chat's own permission mode lives in kv, so older Atelier versions can still open the database
const SELECT_CONVERSATION = `SELECT c.*, k.value AS permission_mode FROM conversations c LEFT JOIN kv k ON k.key = 'chatMode:' || c.id`;

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    path: String(r.path),
    createdAt: Number(r.created_at),
    lastOpenedAt: Number(r.last_opened_at),
  };
}

function toConversation(r: Row): Conversation {
  return {
    id: String(r.id),
    title: String(r.title),
    projectId: r.project_id == null ? null : String(r.project_id),
    sessionId: r.session_id == null ? null : String(r.session_id),
    starred: Number(r.starred) === 1,
    model: r.model == null ? null : String(r.model),
    permissionMode: PERMISSION_MODES.includes(String(r.permission_mode)) ? (String(r.permission_mode) as Conversation['permissionMode']) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toMessage(r: Row): ChatMessage {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    role: String(r.role) as ChatMessage['role'],
    blocks: JSON.parse(String(r.blocks)),
    attachments: r.attachments ? JSON.parse(String(r.attachments)) : undefined,
    sdkUuid: r.sdk_uuid == null ? null : String(r.sdk_uuid),
    error: r.error == null ? null : String(r.error),
    meta: r.meta ? JSON.parse(String(r.meta)) : null,
    createdAt: Number(r.created_at),
  };
}
