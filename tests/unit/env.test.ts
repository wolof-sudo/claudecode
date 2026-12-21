import { describe, expect, it } from 'vitest';
import { looksSecret, sanitizeChildEnv } from '../../src/main/env';
import { Diagnostics, redactSecrets } from '../../src/main/diagnostics';

describe('child environment (S3)', () => {
  const src = {
    PATH: '/bin',
    Path: 'C:\\Windows',
    HTTPS_PROXY: 'http://proxy',
    ANTHROPIC_API_KEY: 'sk-ant-xxx',
    anthropic_auth_token: 'tok', // Windows names are case-insensitive
    CLAUDE_CODE_OAUTH_TOKEN: 'o',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CLAUDE_CODE_SESSION_ID: 's',
    CLAUDECODE: '1',
    CLAUDE_AGENT_SDK_VERSION: '1',
    NODE_OPTIONS: '--require evil.js',
    ELECTRON_RUN_AS_NODE: '1',
    CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe',
    CLAUDE_CODE_USE_BEDROCK: '1',
    UNDEFINED: undefined,
  };
  const out = sanitizeChildEnv(src);

  it('keeps ordinary variables', () => {
    expect(out).toMatchObject({ PATH: '/bin', Path: 'C:\\Windows', HTTPS_PROXY: 'http://proxy' });
  });
  it('drops credentials and session leftovers', () => {
    for (const k of ['ANTHROPIC_API_KEY', 'anthropic_auth_token', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CLAUDE_AGENT_SDK_VERSION', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'UNDEFINED']) {
      expect(out).not.toHaveProperty(k);
    }
  });
  it('keeps deliberate Claude Code settings', () => {
    expect(out.CLAUDE_CODE_GIT_BASH_PATH).toBe('C:\\Git\\bin\\bash.exe');
    expect(out.CLAUDE_CODE_USE_BEDROCK).toBe('1');
  });
  it('looksSecret', () => {
    expect(looksSecret('GITHUB_TOKEN')).toBe(true);
    expect(looksSecret('db_password')).toBe(true);
    expect(looksSecret('PATH')).toBe(false);
  });
});

describe('diagnostics', () => {
  it('redacts keys and tokens', () => {
    const s = redactSecrets('key sk-ant-api03-abcdefghijkl and Authorization: Bearer abcdefghijklmnop api_key=supersecret1');
    expect(s).not.toContain('abcdefghijkl');
    expect(s).not.toContain('supersecret1');
    expect(s).toContain('sk-ant-•••');
  });
  it('redacts text and detail, caps the log at 500 entries', () => {
    const d = new Diagnostics();
    const e = d.add({ level: 'error', source: 'hook', text: 'failed sk-ant-api03-abcdefghijkl', detail: 'token=abcdefghij' });
    expect(e.text).not.toContain('abcdefghijkl');
    expect(e.detail).not.toContain('abcdefghij');
    for (let i = 0; i < 600; i++) d.add({ level: 'info', source: 'app', text: String(i) });
    expect(d.list()).toHaveLength(500);
    expect(d.list().at(-1)!.text).toBe('599');
  });
});
