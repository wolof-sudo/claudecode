import { describe, expect, it } from 'vitest';
import { buildServerConfig, findProjectEntry, redactUrl } from '../../src/main/mcp';

describe('findProjectEntry', () => {
  it('matches Windows paths case- and separator-insensitively', () => {
    const projects = { 'C:/Users/Wolf/Code/app': { a: 1 }, '/home/u/x': { b: 2 } };
    expect(findProjectEntry(projects, 'c:\\users\\wolf\\code\\app\\', 'win32')).toEqual({ a: 1 });
    expect(findProjectEntry(projects, 'C:\\Users\\Wolf\\Code\\other', 'win32')).toBeUndefined();
  });
  it('is exact on posix', () => {
    expect(findProjectEntry({ '/home/u/x': 1 }, '/home/u/x', 'linux')).toBe(1);
    expect(findProjectEntry({ '/home/u/x': 1 }, '/home/u/X', 'linux')).toBeUndefined();
  });
});

describe('redactUrl', () => {
  it('hides credentials and token query values', () => {
    const r = redactUrl('https://user:pw@api.example.com/mcp?api_key=abc&team=1&token=t');
    expect(r).not.toContain('pw');
    expect(r).not.toContain('abc');
    expect(r).not.toContain('token=t');
    expect(r).toContain('team=1');
  });
});

describe('buildServerConfig', () => {
  const base = { name: 'db', scope: 'user' as const, command: '', args: [], url: '', env: {}, headers: {} };
  it('stdio', () => {
    expect(buildServerConfig({ ...base, type: 'stdio', command: ' npx ', args: ['-y', 'srv'], env: { TOKEN: 'a' } }, undefined)).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'srv'],
      env: { TOKEN: 'a' },
    });
  });
  it('keeps a stored secret when the field is left empty', () => {
    expect(buildServerConfig({ ...base, type: 'stdio', command: 'x', env: { TOKEN: '' } }, { env: { TOKEN: 'old' } })).toMatchObject({ env: { TOKEN: 'old' } });
  });
  it('remote servers need https (http only for localhost)', () => {
    expect(buildServerConfig({ ...base, type: 'http', url: 'https://x.dev/mcp', headers: { Authorization: 'Bearer t' } }, undefined)).toEqual({
      type: 'http',
      url: 'https://x.dev/mcp',
      headers: { Authorization: 'Bearer t' },
    });
    expect(() => buildServerConfig({ ...base, type: 'http', url: 'http://x.dev/mcp' }, undefined)).toThrow(/https/);
    expect(buildServerConfig({ ...base, type: 'sse', url: 'http://localhost:3000/sse' }, undefined)).toMatchObject({ type: 'sse' });
  });
  it('rejects bad names, header injection and missing commands', () => {
    expect(() => buildServerConfig({ ...base, name: '../x', type: 'stdio', command: 'x' }, undefined)).toThrow();
    expect(() => buildServerConfig({ ...base, type: 'http', url: 'https://x', headers: { 'X-A': 'a\r\nX-B: b' } }, undefined)).toThrow();
    expect(() => buildServerConfig({ ...base, type: 'stdio', env: { 'A B': 'x' }, command: 'x' }, undefined)).toThrow();
    expect(() => buildServerConfig({ ...base, type: 'stdio', command: '  ' }, undefined)).toThrow();
  });
});
