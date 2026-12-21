import { describe, expect, it } from 'vitest';
import { assertPluginId, parseCatalog, parsePluginResult, validateMarketplaceSource } from '../../src/main/plugins';

describe('plugin ids and marketplace sources', () => {
  it('plugin ids', () => {
    expect(assertPluginId('hello@local-market')).toBe('hello@local-market');
    for (const bad of ['-y', 'a b', 'a@b@c', '../x', '']) expect(() => assertPluginId(bad)).toThrow();
  });
  it('sources: accepted', () => {
    for (const s of ['anthropics/claude-code', 'owner/repo#main', 'https://example.com/m.json', 'git@github.com:o/r.git', '/abs/path']) {
      expect(validateMarketplaceSource(s, 'linux')).toBe(s);
    }
    expect(validateMarketplaceSource('C:\\market', 'win32')).toBe('C:\\market');
    expect(validateMarketplaceSource('\\\\server\\share\\m', 'win32')).toBe('\\\\server\\share\\m');
  });
  it('sources: rejected (options, plain http, relative paths, newlines)', () => {
    for (const s of ['--help', '-y', 'http://example.com/m.json', 'relative/dir/x', 'a\nb', '']) {
      expect(() => validateMarketplaceSource(s, 'linux')).toThrow();
    }
    expect(() => validateMarketplaceSource('/abs', 'win32')).toThrow();
  });
});

describe('CLI output parsing', () => {
  it('a marketplace-declared command is surfaced for confirmation, not accepted', () => {
    const r = parsePluginResult({ code: 1, stderr: '', stdout: 'log\n{"outcome":"needs_confirmation","message":"Confirm","shownCommand":{"command":"npm i x","sha256":"abc"}}' });
    expect(r.ok).toBe(false);
    expect(r.confirmCommand).toEqual({ command: 'npm i x', sha256: 'abc' });
  });
  it('success and plain failure', () => {
    expect(parsePluginResult({ code: 0, stderr: '', stdout: '{"outcome":"ok","message":"Installed"}' })).toEqual({ ok: true, message: 'Installed' });
    expect(parsePluginResult({ code: 1, stderr: 'boom', stdout: '' })).toMatchObject({ ok: false, message: 'boom' });
  });
  it('catalog: installed, available minus installed, marketplaces, builtin', () => {
    const list = JSON.stringify({
      installed: [
        { id: 'hello@m', version: '1.0.0', scope: 'user', enabled: false },
        { id: 'x@builtin', enabled: true },
      ],
      available: [
        { pluginId: 'hello@m', name: 'hello' },
        { pluginId: 'other@m', name: 'other', description: 'd', marketplaceName: 'm', source: { source: 'github', repo: 'o/r' } },
      ],
    });
    const c = parseCatalog(list, JSON.stringify([{ name: 'm', source: 'directory', path: '/m' }]));
    expect(c.installed.map((p) => [p.id, p.enabled, p.builtin])).toEqual([
      ['hello@m', false, false],
      ['x@builtin', true, true],
    ]);
    expect(c.available.map((p) => p.pluginId)).toEqual(['other@m']);
    expect(c.available[0].source).toBe('github o/r');
    expect(c.marketplaces).toEqual([{ name: 'm', source: 'directory', location: '/m' }]);
    expect(parseCatalog('not json', '[]').error).toBeTruthy();
  });
});
