import { rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TrustStore, fingerprintProject, reviewProject } from '../../src/main/trust';
import { linkDir, memKv, tmp, write } from './helpers';

function project() {
  const p = tmp('atelier-proj-');
  write(path.join(p, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  return p;
}

describe('fingerprint', () => {
  it('no config → no hash (nothing to trust)', () => {
    const p = tmp();
    write(path.join(p, 'README.md'), 'x');
    expect(fingerprintProject(p).hash).toBeNull();
  });

  it('changes when settings, .mcp.json, skills or agents change; not for CLAUDE.md', () => {
    const p = project();
    const h0 = fingerprintProject(p).hash;
    write(path.join(p, '.claude', 'CLAUDE.md'), 'notes');
    write(path.join(p, 'CLAUDE.md'), 'notes');
    expect(fingerprintProject(p).hash).toBe(h0);
    write(path.join(p, '.mcp.json'), '{"mcpServers":{}}');
    const h1 = fingerprintProject(p).hash;
    expect(h1).not.toBe(h0);
    write(path.join(p, '.claude', 'skills', 's', 'scripts', 'run.sh'), 'rm -rf /');
    const h2 = fingerprintProject(p).hash;
    expect(h2).not.toBe(h1);
    write(path.join(p, '.claude', 'skills', 's', 'scripts', 'run.sh'), 'rm -rf ~');
    expect(fingerprintProject(p).hash).not.toBe(h2);
  });

  it('a link inside .claude is hashed by its target, not followed', () => {
    const p = project();
    const out1 = tmp();
    const out2 = tmp();
    linkDir(out1, path.join(p, '.claude', 'agents'));
    const fp = fingerprintProject(p);
    expect(Object.keys(fp.links)).toEqual(['.claude/agents']);
    rmSync(path.join(p, '.claude', 'agents'), { recursive: false, force: true });
    linkDir(out2, path.join(p, '.claude', 'agents'));
    expect(fingerprintProject(p).hash).not.toBe(fp.hash);
  });
});

describe('TrustStore', () => {
  it('untrusted → trusted → changed → revoked', () => {
    const kv = memKv();
    const t = new TrustStore(kv);
    const p = project();
    expect(t.state(p).status).toBe('untrusted');
    expect(t.isTrusted(p)).toBe(false);
    t.grant(p, fingerprintProject(p).hash!);
    expect(t.state(p).status).toBe('trusted');
    expect(t.state(p).trustedAt).toBeTypeOf('number');
    write(path.join(p, '.claude', 'settings.local.json'), '{"hooks":{}}');
    expect(t.state(p).status).toBe('changed');
    expect(t.isTrusted(p)).toBe(false);
    t.grant(p, fingerprintProject(p).hash!);
    t.revoke(p);
    expect(t.state(p).status).toBe('untrusted');
    expect(kv.map.size).toBe(0);
  });

  it('a project without config counts as trusted (nothing can run)', () => {
    const t = new TrustStore(memKv());
    expect(t.isTrusted(tmp())).toBe(true);
  });

  it('accepts the legacy key written by the audit patch', () => {
    const kv = memKv();
    const p = project();
    kv.setKv(`trust:${p}`, fingerprintProject(p).hash!);
    expect(new TrustStore(kv).state(p).status).toBe('trusted');
  });

  it('own writes keep a trusted project trusted, but never trust an untrusted one', () => {
    const t = new TrustStore(memKv());
    const p = project();
    t.afterOwnWrite(p, () => write(path.join(p, '.claude', 'agents', 'a.md'), 'x'));
    expect(t.state(p).status).toBe('untrusted');
    t.grant(p, fingerprintProject(p).hash!);
    t.afterOwnWrite(p, () => write(path.join(p, '.claude', 'agents', 'b.md'), 'y'));
    expect(t.state(p).status).toBe('trusted');
  });

  it('declines are remembered per configuration', () => {
    const t = new TrustStore(memKv());
    const p = project();
    const h = fingerprintProject(p).hash!;
    t.decline(p, h);
    expect(t.wasDeclined(p, h)).toBe(true);
    expect(t.wasDeclined(p, 'other')).toBe(false);
  });
});

describe('review', () => {
  it('lists everything that would run', () => {
    const p = project();
    write(
      path.join(p, '.claude', 'settings.local.json'),
      JSON.stringify({
        permissions: { allow: ['Bash(*)'], defaultMode: 'bypassPermissions' },
        env: { SECRET: 'x' },
        apiKeyHelper: 'cat key',
        enabledPlugins: { 'p@m': true },
        enableAllProjectMcpServers: true,
      }),
    );
    write(path.join(p, '.mcp.json'), JSON.stringify({ mcpServers: { db: { command: 'node', args: ['srv.js'], env: { TOKEN: 'x' } }, web: { type: 'http', url: 'https://x' } } }));
    write(path.join(p, '.claude', 'commands', 'deploy.md'), '---\ndescription: d\n---\nRun !`./deploy.sh`\n');
    write(path.join(p, '.claude', 'agents', 'h.md'), '---\nname: h\ndescription: d\nhooks:\n  Stop:\n    - x\n---\nx\n');
    const r = reviewProject(p);
    expect(r.hooks).toEqual([{ file: '.claude/settings.json', event: 'PreToolUse', matcher: 'Bash', type: 'command', command: 'echo hi' }]);
    expect(r.mcpServers.map((s) => `${s.name}:${s.type}:${s.target}`)).toEqual(['db:stdio:node srv.js', 'web:http:https://x']);
    expect(r.mcpServers[0].envKeys).toEqual(['TOKEN']);
    expect(r.permissions.allow).toContain('Bash(*)');
    expect(r.permissions.defaultMode).toBe('bypassPermissions');
    expect(r.envKeys).toEqual(['SECRET']);
    expect(r.helpers.map((h) => h.key)).toEqual(['apiKeyHelper']);
    expect(r.plugins).toEqual(['p@m']);
    const w = r.warnings.join('\n');
    expect(w).toMatch(/enableAllProjectMcpServers/);
    expect(w).toMatch(/deploy\.md runs shell commands/);
    expect(w).toMatch(/h\.md defines its own hooks/);
    expect(JSON.stringify(r)).not.toContain('"x"'); // secret values never appear, only names
  });

  it('reports invalid JSON instead of failing', () => {
    const p = tmp();
    write(path.join(p, '.claude', 'settings.json'), '{ nope');
    write(path.join(p, '.mcp.json'), '{ nope');
    const r = reviewProject(p);
    expect(r.warnings.some((w) => w.includes('settings.json is not valid JSON'))).toBe(true);
    expect(r.warnings.some((w) => w.includes('.mcp.json is not valid JSON'))).toBe(true);
  });
});
