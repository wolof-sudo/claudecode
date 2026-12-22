import { describe, expect, it } from 'vitest';
import { serverRules } from '../../src/main/agent';
import * as S from '../../src/main/ipcSchemas';
import { parseCatalog } from '../../src/main/plugins';
import { applyVars, hasVar, isPluginVariable, referencedVariables } from '../../src/main/pluginVars';

describe('variables plugins ask for', () => {
  it('finds ${NAME} in the official GitHub plugin and ignores placeholders and defaults', () => {
    expect(referencedVariables({ github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}' } } })).toEqual(['GITHUB_PERSONAL_ACCESS_TOKEN']);
    expect(referencedVariables({ x: { command: '${CLAUDE_PLUGIN_ROOT}/run', args: ['${REGION:-eu}', '${user_config.key}'], env: { A: '${DB_URL}', B: '${DB_URL}' } } })).toEqual(['DB_URL']);
    expect(referencedVariables(undefined)).toEqual([]);
  });
  it('refuses variables that change what runs or which account is used', () => {
    for (const n of ['PATH', 'Path', 'NODE_OPTIONS', 'LD_PRELOAD', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE', 'HTTPS_PROXY', 'PYTHONPATH', 'GIT_SSH_COMMAND', 'ComSpec', '1A', 'A-B', ''])
      expect(isPluginVariable(n), n).toBe(false);
    for (const n of ['GITHUB_PERSONAL_ACCESS_TOKEN', 'GITHUB_TOKEN', 'GITLAB_TOKEN', 'DB_URL']) expect(isPluginVariable(n), n).toBe(true);
  });
  it('Windows names are case-insensitive', () => {
    const env: Record<string, string> = { Github_Token: 'old', PATH: 'p' };
    expect(hasVar(env, 'GITHUB_TOKEN', 'win32')).toBe(true);
    expect(hasVar(env, 'GITHUB_TOKEN', 'linux')).toBe(false);
    applyVars(env, { GITHUB_TOKEN: 'new' }, 'win32');
    expect(env).toEqual({ PATH: 'p', GITHUB_TOKEN: 'new' });
  });
  it('the catalog names the variables, never header values', () => {
    const cat = parseCatalog(JSON.stringify([{ id: 'a@m', mcpServers: { a: { headers: { Authorization: 'Bearer ${A_TOKEN}', 'X-Key': 'literal-secret' } } } }]), '[]');
    expect(cat.installed[0].variables).toEqual([{ name: 'A_TOKEN', set: false }]);
    expect(JSON.stringify(cat)).not.toContain('literal-secret');
  });
});

describe('server names from Claude Code', () => {
  it('sign-in accepts plugin servers and connectors, not options', () => {
    for (const name of ['github', 'plugin:github:github', 'claude.ai Google Drive']) expect(S.mcpNameRef.safeParse({ projectId: null, name }).success).toBe(true);
    for (const name of ['--help', '', 'a\nb']) expect(S.mcpNameRef.safeParse({ projectId: null, name }).success).toBe(false);
  });
  it('deny rules cover a whole server', () => {
    expect(serverRules('claude.ai Slack')).toEqual(['mcp__claude_ai_Slack']);
    expect(serverRules('claude.ai Drive (work)')).toEqual(['mcp__claude_ai_Drive__work_', 'mcp__claude_ai_Drive_work']);
  });
});
