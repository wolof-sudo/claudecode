// Chats from outside Atelier: Claude Code transcripts and the claude.ai export.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_HISTORY_TEXT, historyAsText } from '../../src/main/agent';
import { exportedMessages, readExport } from '../../src/main/claudeAiExport';
import { Store } from '../../src/main/db';
import { History, safeFileName } from '../../src/main/history';
import * as S from '../../src/main/ipcSchemas';
import { readPrompt } from '../../src/main/transcripts';
import type { ChatMessage } from '../../src/shared/types';
import { tmp, write } from './helpers';

const SID = '11111111-1111-4111-8111-111111111111';
let root: string;
let proj: string;
let store: Store;
let history: History;
let oldCfg: string | undefined;

beforeEach(() => {
  root = tmp();
  proj = path.join(root, 'my-app');
  mkdirSync(proj);
  oldCfg = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'cfg');
  store = new Store(':memory:');
  history = new History(store, { userData: path.join(root, 'userData'), projects: path.join(root, 'Claude Projects') });
});
afterEach(() => {
  store.close();
  if (oldCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = oldCfg;
});

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type E = Record<string, unknown>;
/** entries linked one after the other unless they say otherwise */
function session(id: string, entries: E[], cwd = proj, mtime?: number) {
  const file = path.join(root, 'cfg', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  const lines = entries.map((e, i) =>
    JSON.stringify({ parentUuid: i ? uid(i) : null, isSidechain: false, uuid: uid(i + 1), timestamp: new Date(1_790_000_000_000 + i * 1000).toISOString(), userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.353', ...e }),
  );
  write(file, lines.join('\n') + '\n');
  if (mtime) utimesSync(file, new Date(mtime), new Date(mtime));
  return file;
}
const user = (content: unknown, extra: E = {}): E => ({ type: 'user', message: { role: 'user', content }, ...extra });
const claude = (content: unknown[], id = 'm', extra: E = {}): E => ({ type: 'assistant', message: { id, role: 'assistant', model: 'claude-x', content }, ...extra });
const text = (t: string) => ({ type: 'text', text: t });
const shape = (ms: ChatMessage[]) => ms.map((m) => `${m.role}: ${m.blocks.map((b) => (b.type === 'tool' ? `[${b.name} ${b.status} ${b.result}]` : b.text)).join(' | ')}`);

describe('local Claude Code chats', () => {
  it('appear with their project, title and date, and are read when opened', async () => {
    const file = session(SID, [user('Fix the login'), claude([text('Done.')])], proj, 1_790_000_500_000);
    const before = readFileSync(file, 'utf8');
    expect(await history.scanLocal()).toMatchObject({ total: 1, added: 1 });
    const [c] = store.listConversations();
    expect(c).toMatchObject({ title: 'Fix the login', sessionId: SID });
    expect(store.getProject(c.projectId!)).toMatchObject({ name: 'my-app' });
    const date = c.updatedAt;
    expect(date).toBeLessThan(Date.now() - 1000);
    await history.load(c.id);
    expect(shape(store.listMessages(c.id))).toEqual(['user: Fix the login', 'assistant: Done.']);
    expect(store.getConversation(c.id)!.updatedAt).toBe(date);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await history.scanLocal()).toMatchObject({ total: 1, added: 0, updated: [] });
  });

  it('leaves out sessions started by programs, such as Atelier itself', async () => {
    session(SID, [user('hi', { entrypoint: 'sdk-ts' }), claude([text('x')], 'm', { entrypoint: 'sdk-ts' })]);
    expect((await history.scanLocal()).added).toBe(0);
  });

  it('do not come back after the user deleted the chat or removed the project', async () => {
    session(SID, [user('one'), claude([text('x')])]);
    await history.scanLocal();
    const [c] = store.listConversations();
    const folder = store.getProject(c.projectId!)!.path;
    store.deleteConversation(c.id);
    store.removeProject(c.projectId!);
    session(SID.replace(/1$/, '2'), [user('two'), claude([text('x')])]);
    expect((await history.scanLocal()).added).toBe(0);
    // opening the folder again brings its remaining chats back
    store.upsertProject(folder, 'my-app');
    expect((await history.scanLocal()).added).toBe(1);
  });

  it('keep working when the project folder is gone', async () => {
    session(SID, [user('old'), claude([text('x')])]);
    rmSync(proj, { recursive: true });
    await history.scanLocal();
    expect(store.listProjects()).toEqual([]);
    const [c] = store.listConversations();
    expect(c.projectId).toBeNull();
    await history.load(c.id);
    expect(store.listMessages(c.id)).toHaveLength(2);
  });

  it('are read again when they went on in the terminal, but not once continued in Atelier', async () => {
    session(SID, [user('one'), claude([text('1')])], proj, 1_790_000_100_000);
    await history.scanLocal();
    const [c] = store.listConversations();
    await history.load(c.id);
    const ids = store.listMessages(c.id).map((m) => m.id);
    session(SID, [user('one'), claude([text('1')]), user('two'), claude([text('2')], 'n')], proj, 1_790_000_200_000);
    expect((await history.scanLocal()).updated).toEqual([c.id]);
    await history.load(c.id);
    expect(store.listMessages(c.id)).toHaveLength(4);
    expect(store.listMessages(c.id).slice(0, 2).map((m) => m.id)).toEqual(ids);

    await history.beforeSend(c.id);
    session(SID, [user('other'), claude([text('1')])], proj, 1_790_000_300_000);
    expect((await history.scanLocal()).updated).toEqual([]);
    await history.load(c.id);
    expect(store.listMessages(c.id)).toHaveLength(4);
  });

  it('a session forked by Atelier does not show up as a second chat', async () => {
    session(SID, [user('one'), claude([text('1')])]);
    await history.scanLocal();
    const [c] = store.listConversations();
    const fork = SID.replace(/1$/, '3');
    store.updateConversation(c.id, { sessionId: fork });
    session(fork, [user('one'), claude([text('1')])]);
    expect((await history.scanLocal()).added).toBe(0);
    store.deleteConversation(c.id);
    expect((await history.scanLocal()).added).toBe(0);
  });

  const read = async (entries: E[]) => {
    session(SID, entries);
    await history.scanLocal();
    const [c] = store.listConversations();
    await history.load(c.id);
    return store.listMessages(c.id);
  };

  it('show what came before a compaction', async () => {
    const ms = await read([
      user('first'),
      claude([text('early')], 'a'),
      { type: 'system', subtype: 'compact_boundary', parentUuid: null, logicalParentUuid: uid(2) },
      user('This session is being continued…', { isCompactSummary: true }),
      user('later'),
      claude([text('late')], 'b'),
    ]);
    expect(shape(ms)).toEqual(['user: first', 'assistant: early | Context compacted.', 'user: later', 'assistant: late']);
  });

  it('leave out abandoned branches and keep parallel tool calls', async () => {
    const tool = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: {} });
    const result = (id: string, content: string, is_error = false) => user([{ type: 'tool_result', tool_use_id: id, content, is_error }]);
    const ms = await read([
      user('go'),
      claude([text('abandoned')], 'x'),
      claude([tool('t1')], 'a', { parentUuid: uid(1) }),
      claude([tool('t2')], 'a'),
      { ...result('t1', 'r1'), parentUuid: uid(3) },
      { ...result('t2', 'r2', true), parentUuid: uid(4) },
      claude([text('end')], 'b'),
    ]);
    expect(shape(ms)).toEqual(['user: go', 'assistant: [Read done r1] | [Read error r2] | end']);
    expect(ms[1].sdkUuid).toBe(uid(7));
  });

  it('show recorded file changes', async () => {
    const ms = await read([
      user('edit'),
      claude([{ type: 'tool_use', id: 't', name: 'Edit', input: {} }]),
      user([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }], {
        toolUseResult: { filePath: path.join(proj, 'src', 'a.ts'), structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-a', '+b', '+c'] }] },
      }),
    ]);
    const b = ms[1].blocks[0];
    expect(b.type === 'tool' && b.change).toMatchObject({ path: 'src/a.ts', kind: 'modified', additions: 2, deletions: 1 });
  });

  it('show commands and hide what programs added to a prompt', () => {
    expect(readPrompt('<command-name>/review</command-name>\n<command-message>review</command-message>\n<command-args>src</command-args>')).toEqual({ kind: 'user', text: '/review src' });
    expect(readPrompt('<local-command-stdout>\x1b[1mok\x1b[0m</local-command-stdout>')).toEqual({ kind: 'output', text: 'ok' });
    expect(readPrompt([text('<ide_opened_file>x</ide_opened_file>'), text('hi'), { type: 'image' }])).toEqual({ kind: 'user', text: 'hi\n\n[image]' });
    expect(readPrompt('<system-reminder>x</system-reminder>')).toBeNull();
    expect(readPrompt('[Request interrupted by user]')).toEqual({ kind: 'interrupted' });
  });

  it('message ids are valid for the window and the send call', async () => {
    const ms = await read([user('a'), claude([text('b')])]);
    for (const m of ms) expect(S.id.safeParse(m.id).success).toBe(true);
  });
});

describe('claude.ai export', () => {
  const root0 = '00000000-0000-4000-8000-000000000000';
  const msg = (uuid: string, parent: string, sender: string, t: string, at: string, extra: E = {}) => ({ uuid, parent_message_uuid: parent, sender, text: t, content: [text(t)], created_at: at, attachments: [], files: [], ...extra });
  const chat = (over: E = {}) => ({
    uuid: 'c1',
    name: 'Holiday plan',
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-02T10:00:00Z',
    project_uuid: 'p1',
    chat_messages: [
      msg('m1', root0, 'human', 'Where to?', '2026-01-01T10:00:00Z', { files: [{ file_name: 'map.png' }] }),
      msg('m2', 'm1', 'assistant', 'Old answer', '2026-01-01T10:00:01Z'),
      msg('m3', 'm1', 'assistant', 'Ticino', '2026-01-01T10:00:05Z'),
    ],
    ...over,
  });
  const project = { uuid: 'p1', name: 'Trips: 2026', description: 'd', prompt_template: 'Be brief.', docs: [{ filename: '../../evil.md', content: 'x' }] };
  const zip = (files: Record<string, unknown>, name = 'export.zip') => {
    const f = path.join(root, name);
    writeFileSync(f, zipSync(Object.fromEntries(Object.entries(files).map(([n, v]) => [n, strToU8(JSON.stringify(v))]))));
    return f;
  };
  const yes = async () => true;

  it('imports chats and projects from separate ZIP files', async () => {
    const r = await history.importExport([zip({ 'conversations.json': [chat(), chat({ uuid: 'c2', chat_messages: [] })], 'users.json': [] }), zip({ 'projects/p1.json': project }, 'p.zip')], yes);
    expect(r).toMatchObject({ added: 1, empty: 1, projects: 1 });
    const [c] = store.listConversations();
    expect(c).toMatchObject({ title: 'Holiday plan', sessionId: null, updatedAt: Date.parse('2026-01-02T10:00:00Z') });
    expect(shape(store.listMessages(c.id))).toEqual(['user: Where to?\n\n*Attached on claude.ai (not part of the export): map.png*', 'assistant: Ticino']);
    const p = store.getProject(c.projectId!)!;
    expect(path.basename(p.path)).toBe('Trips- 2026');
    expect(readFileSync(path.join(p.path, 'CLAUDE.md'), 'utf8')).toContain('Be brief.');
    expect(readdirSync(path.join(p.path, 'knowledge'))).toEqual(['-..-evil.md']);
  });

  it('a second import adds no duplicates and updates chats that went on', async () => {
    await history.importExport([zip({ 'conversations.json': [chat()], 'projects.json': [project] })], yes);
    const again = await history.importExport([zip({ 'conversations.json': [chat({ name: 'Renamed', updated_at: '2026-01-03T10:00:00Z' })], 'projects.json': [project] })], yes);
    expect(again).toMatchObject({ added: 0, projects: 0, unchanged: 0 });
    expect(again.updated).toHaveLength(1);
    expect(store.listConversations().map((c) => c.title)).toEqual(['Renamed']);
    expect(readdirSync(path.join(root, 'Claude Projects'))).toHaveLength(1);
    // continued in Atelier or deleted: left alone
    await history.beforeSend(again.updated[0]);
    const later = zip({ 'conversations.json': [chat({ updated_at: '2026-02-03T10:00:00Z' })] });
    expect(await history.importExport([later], yes)).toMatchObject({ unchanged: 1, updated: [] });
    store.deleteConversation(again.updated[0]);
    expect(await history.importExport([later], yes)).toMatchObject({ unchanged: 1, added: 0 });
  });

  it('creates nothing when the user says no', async () => {
    const r = await history.importExport([zip({ 'conversations.json': [chat()], 'projects.json': [project] })], async () => false);
    expect(r.cancelled).toBe(true);
    expect(store.listConversations()).toEqual([]);
    expect(existsSync(path.join(root, 'Claude Projects'))).toBe(false);
  });

  it('refuses other files with a clear message', () => {
    expect(() => readExport([zip({ 'photos.json': [] })])).toThrow(/No chats found/);
    const f = path.join(root, 'broken.zip');
    writeFileSync(f, 'nope');
    expect(() => readExport([f])).toThrow(/broken\.zip could not be read/);
    expect(statSync(f).size).toBe(4);
  });

  it('shows the current text of artifacts', () => {
    const art = (input: E) => ({ type: 'tool_use', name: 'artifacts', input });
    const c = readExport([
      zip({
        'conversations.json': [
          chat({
            chat_messages: [
              msg('m1', root0, 'human', 'page', '2026-01-01T10:00:00Z'),
              msg('m2', 'm1', 'assistant', '', '2026-01-01T10:00:01Z', {
                content: [art({ id: 'a', command: 'create', title: 'Page', type: 'text/html', content: '<b>$1</b>' }), art({ id: 'a', command: 'update', old_str: '$1', new_str: '$&2' })],
              }),
            ],
          }),
        ],
      }),
    ]).chats[0];
    expect(shape(exportedMessages('x', c))[1]).toContain('```html\n<b>$&2</b>\n```');
  });

  it('file names are safe on Windows', () => {
    expect(safeFileName('a/b:c?', 'x')).toBe('a-b-c-');
    expect(safeFileName('..', 'x')).toBe('x');
    expect(safeFileName('CON', 'x')).toBe('_CON');
  });
});

describe('history handed to Claude', () => {
  const m = (role: 'user' | 'assistant', t: string) => ({ role, blocks: [text(t)] }) as unknown as ChatMessage;
  it('contains both sides and keeps the newest part of a long chat', () => {
    expect(historyAsText([m('user', 'Q'), m('assistant', 'A')])).toContain('User:\nQ\n\nClaude:\nA');
    expect(historyAsText([])).toBeNull();
    const long = historyAsText([m('user', 'x'.repeat(MAX_HISTORY_TEXT)), m('assistant', 'END')])!;
    expect(long).toContain('END');
    expect(long.length).toBeLessThan(MAX_HISTORY_TEXT + 500);
  });
});
