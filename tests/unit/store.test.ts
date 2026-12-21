// Chat list and search in the database.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../../src/main/db';
import type { Block } from '../../src/shared/types';
import { tmp } from './helpers';

let store: Store;
let file: string;
beforeEach(() => {
  file = path.join(tmp(), 'a.sqlite');
  store = new Store(file);
});
afterEach(() => store.close());

let n = 0;
function chat(title: string, blocks: Block[]) {
  const c = store.createConversation(null);
  store.updateConversation(c.id, { title });
  store.saveMessage({ id: `m${++n}`, conversationId: c.id, role: 'user', blocks, createdAt: Date.now() });
  return c.id;
}
const text = (t: string): Block => ({ type: 'text', text: t });
const found = (q: string) => store.searchConversations(q).map((h) => h.title);

describe('search', () => {
  it('finds Windows paths, quotes and line breaks as typed', () => {
    chat('path', [text('open C:\\Users\\me\\proj please')]);
    chat('quote', [text('say "hello there"')]);
    expect(found('C:\\Users\\me')).toEqual(['path']);
    expect(found('"hello')).toEqual(['quote']);
  });
  it('ignores case for umlauts too', () => {
    chat('Übersicht', [text('Ärger mit GRÖSSE')]);
    expect(found('übersicht')).toEqual(['Übersicht']);
    expect(found('ärger')).toEqual(['Übersicht']);
    expect(found('grösse')).toEqual(['Übersicht']);
  });
  it('does not treat % and _ as wildcards', () => {
    chat('plain', [text('abc')]);
    chat('percent', [text('100% sure')]);
    expect(found('%')).toEqual(['percent']);
    expect(found('_')).toEqual([]);
  });
  it('matches what is visible in the chat, not raw tool data', () => {
    chat('tool', [{ type: 'tool', id: 't', name: 'Bash', input: { command: 'needle' }, status: 'done', result: 'needle' }]);
    expect(found('needle')).toEqual([]);
    expect(found('status')).toEqual([]);
  });
  it('one chat with many hits does not push out the others', () => {
    chat('older', [text('word')]);
    const big = chat('big', [text('word')]);
    // one transaction: 300 single commits wait for the disk each time (7 s on Windows CI)
    const db = new DatabaseSync(file);
    db.exec('BEGIN');
    const add = db.prepare("INSERT INTO messages(id, conversation_id, role, blocks, created_at, seq) VALUES(?, ?, 'user', ?, ?, ?)");
    for (let i = 0; i < 300; i++) add.run(`x${i}`, big, JSON.stringify([text('word')]), i, i + 10);
    db.exec('COMMIT');
    db.close();
    expect(found('word').sort()).toEqual(['big', 'older']);
  });
  it('shows the text around the hit', () => {
    chat('s', [text(`${'a '.repeat(40)}target tail`)]);
    expect(store.searchConversations('TARGET')[0].snippet).toMatch(/^….*target tail$/);
  });
});

describe('chat list', () => {
  it('starring or renaming does not move a chat to the top', async () => {
    const a = chat('a', [text('1')]);
    await new Promise((r) => setTimeout(r, 5));
    chat('b', [text('2')]);
    const before = store.getConversation(a)!.updatedAt;
    store.updateConversation(a, { starred: true });
    store.updateConversation(a, { title: 'a2' });
    expect(store.getConversation(a)!.updatedAt).toBe(before);
    expect(store.listConversations().map((c) => c.title)).toEqual(['b', 'a2']);
  });
  it('remembers the permission mode per chat and forgets it with the chat', () => {
    const a = chat('a', [text('1')]);
    const b = chat('b', [text('1')]);
    store.updateConversation(a, { permissionMode: 'acceptEdits' });
    expect(store.listConversations().find((c) => c.id === a)!.permissionMode).toBe('acceptEdits');
    expect(store.getConversation(b)!.permissionMode).toBeNull();
    expect(store.updateConversation(a, { title: 'x' }).permissionMode).toBe('acceptEdits');
    store.deleteConversation(a);
    expect(store.getKv(`chatMode:${a}`)).toBeNull();
  });
});
