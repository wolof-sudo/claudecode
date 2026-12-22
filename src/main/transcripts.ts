// Turns a Claude Code session transcript into the messages Atelier shows.
//
// Claude Code keeps every session as <config dir>/projects/<folder>/<id>.jsonl,
// one JSON entry per line, linked by parentUuid. The SDK's getSessionMessages()
// only returns what is still in Claude's context, so everything before a
// compaction is missing. Atelier therefore reads the file itself (read-only)
// and uses the SDK's version when that does not work out.
import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { Block, ChatMessage, FileChange } from '../shared/types.js';
import { makeChange, relPath, sanitizeInput, toolResultText, truncate } from './agent.js';
import { userConfigDir } from './claudeConfig.js';

type Content = string | Array<Record<string, unknown>>;

export interface Entry {
  type: string;
  subtype?: string;
  uuid: string;
  parent: string | null;
  order: number;
  timestamp?: string;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  message?: { id?: string; model?: string; content?: Content };
  toolUseResult?: unknown;
  cwd?: string;
}

const SESSION_ID = /^[0-9a-f-]{36}$/i;

/** The transcript file of a session, or null. */
export function sessionFile(sessionId: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!SESSION_ID.test(sessionId)) return null;
  const root = path.join(userConfigDir(env), 'projects');
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch {
    return null;
  }
  const files = dirs.map((d) => path.join(root, d, `${sessionId}.jsonl`)).filter((f) => existsSync(f));
  // a session continued from another folder can exist twice: the newer one counts
  return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

async function readEntries(file: string): Promise<Entry[]> {
  const out: Entry[] = [];
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // Claude Code may be writing the last line right now
    }
    if (!o || typeof o.uuid !== 'string' || o.isSidechain === true) continue;
    const talk = o.type === 'user' || o.type === 'assistant';
    const parent = o.parentUuid ?? o.logicalParentUuid;
    out.push({
      type: String(o.type),
      subtype: typeof o.subtype === 'string' ? o.subtype : undefined,
      uuid: o.uuid,
      parent: typeof parent === 'string' ? parent : null,
      order: out.length,
      timestamp: typeof o.timestamp === 'string' ? o.timestamp : undefined,
      isMeta: o.isMeta === true,
      isCompactSummary: o.isCompactSummary === true,
      message: talk ? (o.message as Entry['message']) : undefined,
      toolUseResult: talk ? o.toolUseResult : undefined,
      cwd: typeof o.cwd === 'string' ? o.cwd : undefined,
    });
  }
  return out;
}

const isTalk = (e: Entry) => e.type === 'user' || e.type === 'assistant';

/** The conversation as last seen by the user: no abandoned branches, but with everything before compactions. */
export function activeChain(entries: Entry[]): Entry[] {
  const byId = new Map(entries.map((e) => [e.uuid, e]));
  const picked = new Set<Entry>();
  let cur = entries.findLast(isTalk);
  while (cur && !picked.has(cur)) {
    picked.add(cur);
    let next: Entry | undefined = cur.parent ? byId.get(cur.parent) : undefined;
    if (!next && cur.subtype === 'compact_boundary') {
      const before = cur.order;
      next = entries.findLast((e) => e.order < before && isTalk(e));
    }
    cur = next;
  }
  // tools called in parallel are siblings of the chain, not part of it
  const answers = new Set([...picked].flatMap((e) => (e.type === 'assistant' && e.message?.id ? [e.message.id] : [])));
  const calls = new Set<string>();
  for (const e of entries) {
    if (e.type !== 'assistant' || !e.message?.id || !answers.has(e.message.id)) continue;
    picked.add(e);
    for (const b of blocksOf(e.message.content)) if (b.type === 'tool_use') calls.add(String(b.id));
  }
  for (const e of entries) if (e.type === 'user' && blocksOf(e.message?.content).some((b) => b.type === 'tool_result' && calls.has(String(b.tool_use_id)))) picked.add(e);
  return [...picked].filter(isTalk).sort((a, b) => a.order - b.order);
}

function blocksOf(c: Content | undefined): Array<Record<string, unknown>> {
  if (typeof c === 'string') return [{ type: 'text', text: c }];
  return Array.isArray(c) ? c.filter((b) => b && typeof b === 'object') : [];
}

/** Stable per chat and entry, so reading a transcript again keeps the message ids the window knows. */
export function derivedId(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('\0')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const tag = (s: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)?.[1]?.trim();
/** context that programs add to a prompt; the user never typed or saw it */
const HIDDEN = /<(system-reminder|local-command-caveat|ide_opened_file|ide_selection|ide_diagnostics|task-notification|command-message)>[\s\S]*?<\/\1>/g;
 
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

type Prompt = { kind: 'user'; text: string } | { kind: 'output'; text: string } | { kind: 'interrupted' } | null;

export function readPrompt(content: Content | undefined): Prompt {
  const blocks = blocksOf(content);
  const raw = blocks.filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('\n');
  if (/^\s*\[Request interrupted by user/.test(raw)) return { kind: 'interrupted' };
  const out = ['local-command-stdout', 'local-command-stderr', 'bash-stdout', 'bash-stderr'].map((t) => tag(raw, t)).filter(Boolean).join('\n').replace(ANSI, '').trim();
  if (/^\s*<(local-command|bash)-std(out|err)>/.test(raw)) return out ? { kind: 'output', text: out } : null;
  const bash = tag(raw, 'bash-input');
  if (bash) return { kind: 'user', text: `! ${bash}` };
  const cmd = tag(raw, 'command-name');
  if (cmd) return { kind: 'user', text: `/${cmd.replace(/^\//, '')} ${tag(raw, 'command-args') ?? ''}`.trim() };
  const images = blocks.filter((b) => b.type === 'image').length;
  const text = [raw.replace(HIDDEN, '').trim(), images ? `[${images === 1 ? 'image' : `${images} images`}]` : ''].filter(Boolean).join('\n\n');
  return text ? { kind: 'user', text } : null;
}

/** The file change a tool recorded in the transcript. */
function recordedChange(result: unknown, cwd: string): FileChange | undefined {
  const r = result as { filePath?: unknown; type?: unknown; content?: unknown; structuredPatch?: unknown } | null;
  if (!r || typeof r !== 'object' || typeof r.filePath !== 'string') return undefined;
  const rel = relPath(cwd, path.resolve(cwd, r.filePath));
  if (r.type === 'create' && typeof r.content === 'string') return makeChange(rel, null, r.content) ?? undefined;
  if (!Array.isArray(r.structuredPatch) || !r.structuredPatch.length) return undefined;
  const hunks = r.structuredPatch as Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }>;
  if (!hunks.every((h) => Array.isArray(h?.lines))) return undefined;
  const lines = hunks.flatMap((h) => h.lines);
  return {
    path: rel,
    kind: 'modified',
    diff: truncate(`--- a/${rel}\n+++ b/${rel}\n${hunks.map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}`).join('\n')}\n`, 120_000),
    additions: lines.filter((l) => l.startsWith('+')).length,
    deletions: lines.filter((l) => l.startsWith('-')).length,
  };
}

export function toMessages(conversationId: string, chain: Entry[], cwd: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  let last = 0;
  const add = (role: ChatMessage['role'], e: Entry): ChatMessage => {
    // the window sorts by time, so equal or missing times must not mix up the order
    const at = Date.parse(e.timestamp ?? '');
    last = Math.max(last + 1, Number.isFinite(at) ? at : 0);
    const m: ChatMessage = { id: derivedId(conversationId, role, e.uuid), conversationId, role, blocks: [], sdkUuid: role === 'user' ? e.uuid : null, createdAt: last };
    out.push(m);
    return m;
  };
  const answer = (e: Entry) => (out.at(-1)?.role === 'assistant' ? out.at(-1)! : add('assistant', e));
  const tools = new Map<string, Extract<Block, { type: 'tool' }>>();

  for (const e of chain) {
    if (e.type === 'assistant') {
      const content = blocksOf(e.message?.content);
      if (e.message?.model === '<synthetic>' && content.every((b) => b.text === 'No response requested.')) continue;
      const m = answer(e);
      m.sdkUuid = e.uuid;
      if (e.message?.model && e.message.model !== '<synthetic>') m.meta = { model: e.message.model };
      for (const b of content) {
        if (b.type === 'text' && String(b.text ?? '').trim()) m.blocks.push({ type: 'text', text: String(b.text) });
        else if (b.type === 'thinking' && String(b.thinking ?? '').trim()) m.blocks.push({ type: 'thinking', text: String(b.thinking) });
        else if (b.type === 'tool_use' && !tools.has(String(b.id))) {
          const t = { type: 'tool' as const, id: String(b.id), name: String(b.name), input: sanitizeInput((b.input ?? {}) as Record<string, unknown>), status: 'done' as const };
          tools.set(t.id, t);
          m.blocks.push(t);
        }
      }
      continue;
    }
    const results = blocksOf(e.message?.content).filter((b) => b.type === 'tool_result');
    for (const r of results) {
      const t = tools.get(String(r.tool_use_id));
      if (!t) continue;
      t.result = truncate(toolResultText(r.content));
      if (r.is_error) t.status = 'error';
      else t.change = recordedChange(e.toolUseResult, e.cwd ?? cwd);
    }
    if (results.length || e.isMeta) continue;
    if (e.isCompactSummary) {
      answer(e).blocks.push({ type: 'notice', kind: 'compact', text: 'Context compacted.' });
      continue;
    }
    const p = readPrompt(e.message?.content);
    if (p?.kind === 'user') add('user', e).blocks.push({ type: 'text', text: p.text });
    else if (p?.kind === 'output') answer(e).blocks.push({ type: 'notice', kind: 'command', text: p.text.slice(0, 8000) });
    else if (p) answer(e).error = 'Stopped';
  }
  return out.filter((m) => m.blocks.length || m.error);
}

/** Reads a session's full history. `file` may be null: then only the SDK is asked. */
export async function readSession(conversationId: string, sessionId: string, file: string | null, cwd: string): Promise<ChatMessage[]> {
  if (file) {
    const messages = toMessages(conversationId, activeChain(await readEntries(file)), cwd);
    if (messages.length) return messages;
  }
  const raw = (await getSessionMessages(sessionId)) as Array<{ type: string; uuid: string; message: unknown; timestamp?: string; is_meta?: boolean; isCompactSummary?: boolean }>;
  return toMessages(
    conversationId,
    raw.map((m, order) => ({ type: m.type, uuid: m.uuid, parent: null, order, timestamp: m.timestamp, isMeta: m.is_meta, isCompactSummary: m.isCompactSummary, message: m.message as Entry['message'] })),
    cwd,
  );
}
