// Window placement, notification texts, diff statistics, clipboard file schema.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentEvent, Conversation } from '../../src/shared/types';
import { isOutside, makeChange } from '../../src/main/agent';
import { pastedFile, conversationPatch } from '../../src/main/ipcSchemas';
import { notificationFor } from '../../src/main/notifications';
import { DEFAULT_WINDOW, parseWindowState, placeWindow } from '../../src/main/windowState';

const main = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1920, y: 0, width: 1920, height: 1040 };

describe('window placement', () => {
  const onLeft = { x: -1500, y: 100, width: 1200, height: 800 };
  it('keeps a position that is on a screen', () => expect(placeWindow(onLeft, [main, left])).toEqual(onLeft));
  it('recentres when the monitor is gone', () => expect(placeWindow({ ...onLeft, maximized: true }, [main])).toEqual({ width: 1200, height: 800, maximized: true }));
  it('recentres when only a sliver or no title bar is reachable', () => {
    expect(placeWindow({ x: 1900, y: 100, width: 1200, height: 800 }, [main]).x).toBeUndefined();
    expect(placeWindow({ x: 100, y: 1035, width: 1200, height: 800 }, [main]).x).toBeUndefined();
    expect(placeWindow({ x: 100, y: -400, width: 1200, height: 800 }, [main]).x).toBeUndefined();
  });
  it('accepts the small negative offset of a snapped Windows window', () => expect(placeWindow({ x: -7, y: -7, width: 974, height: 1047 }, [main]).x).toBe(-7));
  it('survives missing or broken saved data', () => {
    for (const raw of [null, '', '{', 'null', '{"width":"x"}']) expect(parseWindowState(raw)).toEqual(DEFAULT_WINDOW);
  });
});

describe('notifications', () => {
  const conversation = { id: 'c', title: 'Fix the build' } as Conversation;
  const end = (error: string | null) => ({ kind: 'turn-end', conversationId: 'c', conversation, message: { error } }) as AgentEvent;
  it('announces finished and failed turns but not ones the user stopped', () => {
    expect(notificationFor(end(null), () => undefined)).toEqual({ conversationId: 'c', title: 'Fix the build', body: 'Claude is done.' });
    expect(notificationFor(end('boom'), () => undefined)?.body).toMatch(/error/);
    expect(notificationFor(end('Stopped'), () => undefined)).toBeNull();
  });
  it('never shows the command or file itself', () => {
    const e = { kind: 'permission', request: { requestId: 'r', conversationId: 'c', kind: 'tool', toolName: 'Bash', input: { command: 'deploy --token SECRET' }, canRemember: false } } as AgentEvent;
    const n = notificationFor(e, () => 'Fix the build')!;
    expect(n.body).toMatch(/run a command/);
    expect(JSON.stringify(n)).not.toContain('SECRET');
  });
  it('ignores streaming events', () => expect(notificationFor({ kind: 'turn-start', conversationId: 'c', messageId: 'm' }, () => 'x')).toBeNull());
});

describe('change statistics', () => {
  it('counts lines that look like diff headers', () => {
    const c = makeChange('q.sql', '-- old comment\nselect 1;\n', '++ new\nselect 1;\n')!;
    expect([c.additions, c.deletions]).toEqual([1, 1]);
  });
});

describe('paths in permission requests', () => {
  it('knows what is outside the project', () => {
    const root = path.resolve('/work/app');
    expect(isOutside(root, path.join(root, 'notes', 'a.txt'))).toBe(false);
    expect(isOutside(root, '..data/x')).toBe(false);
    expect(isOutside(root, path.resolve('/work/app2/a'))).toBe(true);
    expect(isOutside(root, path.resolve('/etc/hosts'))).toBe(true);
  });
});

describe('schemas', () => {
  it('pasted files need content and a name', () => {
    expect(pastedFile.safeParse({ name: 'image.png', data: new Uint8Array([1]) }).success).toBe(true);
    expect(pastedFile.safeParse({ name: 'image.png', data: new Uint8Array() }).success).toBe(false);
    expect(pastedFile.safeParse({ name: '', data: new Uint8Array([1]) }).success).toBe(false);
    expect(pastedFile.safeParse({ name: 'a', data: 'text' }).success).toBe(false);
  });
  it('a chat can never be switched to bypassPermissions', () => {
    expect(conversationPatch.safeParse({ permissionMode: 'plan' }).success).toBe(true);
    expect(conversationPatch.safeParse({ permissionMode: 'bypassPermissions' }).success).toBe(false);
  });
});
