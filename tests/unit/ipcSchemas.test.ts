import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as S from '../../src/main/ipcSchemas';

const pid = randomUUID();

describe('IPC validation', () => {
  it('permission modes that skip prompts cannot be set from the renderer', () => {
    for (const m of ['bypassPermissions', 'dontAsk', 'auto']) {
      expect(S.settingsPatch.safeParse({ permissionMode: m }).success).toBe(false);
    }
    expect(S.settingsPatch.safeParse({ permissionMode: 'plan' }).success).toBe(true);
    expect(S.settingsPatch.safeParse({ unknownKey: 1 }).success).toBe(false);
    for (const m of ['system', 'full', 'off']) expect(S.settingsPatch.safeParse({ mascotMotion: m }).success).toBe(true);
    expect(S.settingsPatch.safeParse({ mascotMotion: 'wild' }).success).toBe(false);
  });
  it('permission answers', () => {
    expect(S.permissionAnswer.safeParse({ requestId: pid, decision: 'allow', answers: { 'Q?': 'A' } }).success).toBe(true);
    expect(S.permissionAnswer.safeParse({ requestId: pid, decision: 'allow', mode: 'bypassPermissions' }).success).toBe(false);
    expect(S.permissionAnswer.safeParse({ requestId: 'x', decision: 'allow' }).success).toBe(false);
  });
  it('single-line fields refuse newlines (no front-matter injection)', () => {
    const base = { projectId: pid, scope: 'project', name: 'n', description: 'd', allowedTools: '', model: '', body: 'b' };
    expect(S.skillInput.safeParse(base).success).toBe(true);
    expect(S.skillInput.safeParse({ ...base, description: 'a\nhooks: x' }).success).toBe(false);
    expect(S.skillInput.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
  it('hooks: only known events and command hooks', () => {
    const h = { event: 'PreToolUse', matcher: 'Bash', type: 'command', command: 'x', timeout: null };
    expect(S.hooksWrite.safeParse({ projectId: null, scope: 'user', hooks: [h] }).success).toBe(true);
    expect(S.hooksWrite.safeParse({ projectId: null, scope: 'user', hooks: [{ ...h, event: 'Nope' }] }).success).toBe(false);
    expect(S.hooksWrite.safeParse({ projectId: null, scope: 'user', hooks: [{ ...h, type: 'http' }] }).success).toBe(false);
  });
  it('plugins and marketplaces: no option injection', () => {
    expect(S.pluginInstall.safeParse({ projectId: null, id: '-y', scope: 'user' }).success).toBe(false);
    expect(S.pluginInstall.safeParse({ projectId: null, id: 'a@b', scope: 'user' }).success).toBe(true);
    expect(S.marketAdd.safeParse({ projectId: null, source: '--help', scope: 'user' }).success).toBe(false);
  });
});
