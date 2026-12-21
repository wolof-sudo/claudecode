import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deleteExtension, listExtensions, readHooks, saveAgent, saveCommand, saveSkill, writeHooks } from '../../src/main/extensions';
import { linkDir, tmp, write } from './helpers';

function setup() {
  const home = tmp('atelier-home-');
  const proj = tmp('atelier-proj-');
  const env = { HOME: home, USERPROFILE: home };
  return { home, proj, env, cfg: path.join(home, '.claude') };
}

describe('skills, agents and commands', () => {
  it('create, list, rename and delete a project skill (folder with scripts moves along)', () => {
    const { proj, env } = setup();
    saveSkill(proj, { scope: 'project', name: 'greet', description: 'Greets', allowedTools: 'Read', model: '', body: 'Say hi\n' }, env);
    write(path.join(proj, '.claude', 'skills', 'greet', 'scripts', 'x.sh'), 'echo');
    let l = listExtensions(proj, env);
    expect(l.skills.map((s) => [s.name, s.scope, s.description, s.allowedTools])).toEqual([['greet', 'project', 'Greets', 'Read']]);
    saveSkill(proj, { scope: 'project', name: 'hello', description: 'Greets', allowedTools: '', model: '', body: 'Say hi\n', replaces: 'greet' }, env);
    expect(existsSync(path.join(proj, '.claude', 'skills', 'hello', 'scripts', 'x.sh'))).toBe(true);
    expect(existsSync(path.join(proj, '.claude', 'skills', 'greet'))).toBe(false);
    l = listExtensions(proj, env);
    expect(l.skills[0].name).toBe('hello');
    expect(l.skills[0].allowedTools).toBe('');
    deleteExtension(proj, 'skill', 'project', 'hello', env);
    expect(listExtensions(proj, env).skills).toEqual([]);
  });

  it('user-scope agent keeps frontmatter keys Atelier does not edit', () => {
    const { cfg, env } = setup();
    write(path.join(cfg, 'agents', 'rev.md'), '---\nname: rev\ndescription: old\ncolor: blue\npermissionMode: plan\n---\nOld prompt\n');
    saveAgent(null, { scope: 'user', name: 'rev', description: 'Reviews', tools: 'Read, Grep', model: 'sonnet', body: 'New prompt' }, env);
    const txt = readFileSync(path.join(cfg, 'agents', 'rev.md'), 'utf8');
    expect(txt).toContain('color: blue');
    expect(txt).toContain('permissionMode: plan');
    expect(txt).toContain('tools: Read, Grep');
    expect(txt).not.toContain('old');
    const a = listExtensions(null, env).agents[0];
    expect(a).toMatchObject({ name: 'rev', scope: 'user', description: 'Reviews', tools: 'Read, Grep', model: 'sonnet' });
  });

  it('commands: rename removes the old file; duplicate names are refused', () => {
    const { proj, env } = setup();
    const c = { scope: 'project' as const, name: 'deploy', description: 'Deploy', argumentHint: '[env]', allowedTools: '', model: '', body: 'Deploy $ARGUMENTS' };
    saveCommand(proj, c, env);
    saveCommand(proj, { ...c, name: 'other' }, env);
    expect(() => saveCommand(proj, { ...c, name: 'other', replaces: 'deploy' }, env)).toThrow(/exists/);
    saveCommand(proj, { ...c, name: 'ship', replaces: 'deploy' }, env);
    expect(listExtensions(proj, env).commands.map((x) => x.name).sort()).toEqual(['other', 'ship']);
    expect(listExtensions(proj, env).commands.find((x) => x.name === 'ship')!.argumentHint).toBe('[env]');
  });

  it('refuses traversal names, project scope without a project and empty descriptions', () => {
    const { proj, env } = setup();
    const s = { scope: 'project' as const, name: '../../evil', description: 'x', allowedTools: '', model: '', body: '' };
    expect(() => saveSkill(proj, s, env)).toThrow();
    expect(() => saveSkill(null, { ...s, name: 'ok' }, env)).toThrow();
    expect(() => saveSkill(proj, { ...s, name: 'ok', description: ' ' }, env)).toThrow();
    expect(() => deleteExtension(proj, 'agent', 'project', '..', env)).toThrow();
  });

  it('a skills folder that is a link to outside is not written through', () => {
    const { proj, env } = setup();
    const outside = tmp();
    linkDir(outside, path.join(proj, '.claude', 'skills'));
    expect(() => saveSkill(proj, { scope: 'project', name: 'x', description: 'd', allowedTools: '', model: '', body: 'b' }, env)).toThrow();
    expect(existsSync(path.join(outside, 'x'))).toBe(false);
  });

  it('deleting a skill that links outside the project is refused and never follows the link', () => {
    const { proj, env } = setup();
    const outside = tmp();
    write(path.join(outside, 'SKILL.md'), '---\nname: l\ndescription: d\n---\n');
    linkDir(outside, path.join(proj, '.claude', 'skills', 'l'));
    // the link itself leads outside, so even deleting is refused rather than followed
    expect(() => deleteExtension(proj, 'skill', 'project', 'l', env)).toThrow();
    expect(existsSync(path.join(outside, 'SKILL.md'))).toBe(true);
  });
});

describe('hooks', () => {
  it('edits command hooks and keeps other hook types and unknown keys', () => {
    const { proj, env } = setup();
    const f = path.join(proj, '.claude', 'settings.local.json');
    write(
      f,
      JSON.stringify({
        model: 'opus',
        hooks: {
          Stop: [{ hooks: [{ type: 'prompt', prompt: 'check' }] }],
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'old' }] }],
        },
      }),
    );
    const before = readHooks('local', proj, env);
    expect(before.hooks).toEqual([{ event: 'PreToolUse', matcher: 'Bash', type: 'command', command: 'old', timeout: null }]);
    expect(before.otherHooks).toBe(1);
    writeHooks('local', proj, [{ event: 'PostToolUse', matcher: 'Edit|Write', type: 'command', command: 'npm run lint', timeout: 30 }], env);
    const j = JSON.parse(readFileSync(f, 'utf8'));
    expect(j.model).toBe('opus');
    expect(j.hooks.Stop).toEqual([{ hooks: [{ type: 'prompt', prompt: 'check' }] }]);
    expect(j.hooks.PreToolUse).toBeUndefined();
    expect(j.hooks.PostToolUse).toEqual([{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npm run lint', timeout: 30 }] }]);
  });

  it('invalid JSON is reported and never overwritten', () => {
    const { proj, env } = setup();
    const f = path.join(proj, '.claude', 'settings.json');
    write(f, '{ broken');
    expect(readHooks('project', proj, env).error).toMatch(/JSON/);
    expect(() => writeHooks('project', proj, [], env)).toThrow();
    expect(readFileSync(f, 'utf8')).toBe('{ broken');
  });

  it('a .claude folder that links outside the project is not written through', () => {
    const { proj, env } = setup();
    const outside = tmp();
    linkDir(outside, path.join(proj, '.claude'));
    expect(() => writeHooks('project', proj, [], env)).toThrow();
    expect(existsSync(path.join(outside, 'settings.json'))).toBe(false);
  });

  it('validates hooks', () => {
    const { proj, env } = setup();
    expect(() => writeHooks('project', proj, [{ event: 'Stop', matcher: '', type: 'command', command: ' ', timeout: null }], env)).toThrow();
    expect(() => writeHooks('project', proj, [{ event: 'Stop', matcher: '', type: 'command', command: 'x', timeout: 0 }], env)).toThrow();
  });
});
