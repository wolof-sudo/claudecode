// Reads the data export of claude.ai (Settings → Privacy → Export data): one or
// more ZIP files with conversations.json and the projects. There is no public
// interface for reading a person's claude.ai chats directly, so this file is the
// supported way. Its format is not documented; everything here is defensive.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { Block, ChatMessage } from '../shared/types.js';
import { sanitizeInput, toolResultText, truncate } from './agent.js';
import { derivedId } from './transcripts.js';

type Obj = Record<string, unknown>;

export interface ExportedChat {
  uuid: string;
  name: string;
  projectUuid: string | null;
  createdAt: number;
  updatedAt: number;
  raw: Obj[];
}

export interface ExportedProject {
  uuid: string;
  name: string;
  description: string;
  instructions: string;
  docs: { name: string; content: string }[];
}

export interface ExportData {
  chats: ExportedChat[];
  projects: ExportedProject[];
  /** chats without any message */
  empty: number;
}

const MAX_FILE = 1024 * 1024 * 1024;
const MAX_UNPACKED = 1536 * 1024 * 1024;
const WANTED = /(^|\/)(conversations|projects)[^/]*\.json$|(^|\/)projects[^/]*\/[^/]+\.json$/i;

const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const time = (v: unknown) => Date.parse(str(v)) || 0;

export function readExport(files: string[]): ExportData {
  const chats = new Map<string, ExportedChat>();
  const projects = new Map<string, ExportedProject>();
  let empty = 0;
  let recognised = false;

  const take = (text: string) => {
    const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    for (const item of Array.isArray(data) ? data : [data]) {
      const o = obj(item);
      if (!o || !str(o.uuid)) continue;
      if (Array.isArray(o.chat_messages)) {
        recognised = true;
        const raw = o.chat_messages.map(obj).filter((m): m is Obj => !!m);
        if (!raw.some((m) => messageBlocks(m).length)) {
          empty++;
          continue;
        }
        const c: ExportedChat = {
          uuid: str(o.uuid),
          name: str(o.name).trim(),
          projectUuid: str(o.project_uuid) || str(obj(o.project)?.uuid) || null,
          createdAt: time(o.created_at),
          updatedAt: time(o.updated_at) || time(o.created_at),
          raw,
        };
        const seen = chats.get(c.uuid);
        if (!seen || seen.updatedAt < c.updatedAt) chats.set(c.uuid, c);
      } else if ('prompt_template' in o || Array.isArray(o.docs)) {
        recognised = true;
        projects.set(str(o.uuid), {
          uuid: str(o.uuid),
          name: str(o.name).trim() || 'Untitled project',
          description: str(o.description).trim(),
          instructions: str(o.prompt_template).trim(),
          docs: (Array.isArray(o.docs) ? o.docs : []).map(obj).flatMap((d) => (d && str(d.content) ? [{ name: str(d.filename) || 'document.txt', content: str(d.content) }] : [])),
        });
      }
    }
  };

  for (const file of files) {
    const base = path.basename(file);
    if (statSync(file).size > MAX_FILE) throw new Error(`${base} is larger than 1 GB, which Atelier cannot read.`);
    try {
      if (/\.json$/i.test(file)) {
        take(readFileSync(file, 'utf8'));
        continue;
      }
      let size = 0;
      const entries = unzipSync(readFileSync(file), {
        filter: (f) => {
          if (!WANTED.test(f.name.replace(/\\/g, '/'))) return false;
          size += f.originalSize;
          if (size > MAX_UNPACKED) throw new Error('its content is too large');
          return true;
        },
      });
      for (const data of Object.values(entries)) take(strFromU8(data));
    } catch (e) {
      throw new Error(`${base} could not be read: ${(e as Error).message}`, { cause: e });
    }
  }
  if (!recognised) throw new Error('No chats found. Choose the ZIP file from the “Your data is ready” e-mail, without unpacking it.');
  return { chats: [...chats.values()], projects: [...projects.values()], empty };
}

/** Edits and retries stay in the export as branches: follow the newest message back to the start. */
function activeBranch(raw: Obj[]): Obj[] {
  const byId = new Map(raw.map((m) => [str(m.uuid), m]));
  if (!raw.some((m) => byId.has(str(m.parent_message_uuid)))) return raw;
  let cur: Obj | undefined = raw.reduce((a, b) => (time(b.created_at) >= time(a.created_at) ? b : a));
  const out: Obj[] = [];
  const seen = new Set<Obj>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.unshift(cur);
    cur = byId.get(str(cur.parent_message_uuid));
  }
  return out;
}

const LANGUAGE: Record<string, string> = {
  'text/markdown': 'markdown',
  'text/html': 'html',
  'image/svg+xml': 'svg',
  'application/vnd.ant.mermaid': 'mermaid',
  'application/vnd.ant.react': 'jsx',
};

function fence(content: string, lang: string) {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((r) => r.length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${content}\n${f}`;
}

/** `artifacts` holds the current text of each artifact while a chat is read from start to end. */
function messageBlocks(m: Obj, artifacts = new Map<string, { title: string; lang: string; content: string }>()): Block[] {
  const blocks: Block[] = [];
  const content = (Array.isArray(m.content) ? m.content : []).map(obj).filter((b): b is Obj => !!b);
  for (const [i, b] of content.entries()) {
    if (b.type === 'text' && str(b.text).trim()) blocks.push({ type: 'text', text: str(b.text) });
    else if (b.type === 'thinking' && str(b.thinking).trim()) blocks.push({ type: 'thinking', text: str(b.thinking) });
    else if (b.type === 'tool_use') {
      const input = obj(b.input) ?? {};
      if (b.name === 'artifacts') {
        const id = str(input.id);
        const prev = artifacts.get(id);
        const next = {
          title: str(input.title) || prev?.title || 'Artifact',
          lang: str(input.language) || LANGUAGE[str(input.type)] || prev?.lang || '',
          content: input.command === 'update' ? (prev?.content ?? '').replace(str(input.old_str), () => str(input.new_str)) : str(input.content),
        };
        artifacts.set(id, next);
        if (next.content) blocks.push({ type: 'text', text: `**${next.title}**\n\n${fence(next.content, next.lang)}` });
      } else blocks.push({ type: 'tool', id: str(b.id) || `${str(m.uuid)}-${i}`, name: str(b.name) || 'Tool', input: sanitizeInput(input), status: 'done' });
    } else if (b.type === 'tool_result' && b.name !== 'artifacts') {
      const open = blocks.filter((x): x is Extract<Block, { type: 'tool' }> => x.type === 'tool');
      // some exports leave out which call a result belongs to; then it is the first one still without
      const t = open.find((x) => x.id === b.tool_use_id) ?? open.find((x) => x.result === undefined && x.name === b.name);
      if (!t) continue;
      t.result = truncate(toolResultText(b.content));
      if (b.is_error === true) t.status = 'error';
    }
  }
  if (!blocks.length && str(m.text).trim()) blocks.push({ type: 'text', text: str(m.text) });
  const attachments = (Array.isArray(m.attachments) ? m.attachments : []).map(obj).filter((a): a is Obj => !!a);
  const names = new Set<string>();
  for (const a of attachments) {
    const name = str(a.file_name) || 'Pasted text';
    names.add(name);
    if (str(a.extracted_content)) blocks.push({ type: 'text', text: `**${name}**\n\n${fence(truncate(str(a.extracted_content)), '')}` });
  }
  const missing = [...attachments.filter((a) => !str(a.extracted_content)), ...(Array.isArray(m.files) ? m.files : []).map(obj).filter((f) => f && !names.has(str(f.file_name)))]
    .map((f) => str(f?.file_name))
    .filter(Boolean);
  if (missing.length) blocks.push({ type: 'text', text: `*Attached on claude.ai (not part of the export): ${missing.join(', ')}*` });
  return blocks;
}

export function exportedMessages(conversationId: string, chat: ExportedChat): ChatMessage[] {
  const out: ChatMessage[] = [];
  const artifacts = new Map<string, { title: string; lang: string; content: string }>();
  let last = 0;
  for (const [i, m] of activeBranch(chat.raw).entries()) {
    const blocks = messageBlocks(m, artifacts);
    if (!blocks.length) continue;
    const role = m.sender === 'human' ? 'user' : 'assistant';
    last = Math.max(last + 1, time(m.created_at));
    // the window shows a user message as one text
    const shown: Block[] = role === 'user' ? [{ type: 'text', text: blocks.map((b) => (b.type === 'text' ? b.text : '')).filter(Boolean).join('\n\n') }] : blocks;
    out.push({ id: derivedId(conversationId, str(m.uuid) || String(i)), conversationId, role, blocks: shown, sdkUuid: null, createdAt: last });
  }
  return out;
}
