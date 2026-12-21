// Environment for Claude Code child processes (audit finding S3).
//
// Atelier passes the user's normal environment through (PATH, proxies, tool
// locations), because Claude Code's shell commands need it, but removes what
// would silently change which account Claude Code uses or how it behaves:
// credentials (Atelier decides the auth mode) and the CLAUDE_CODE_* / CLAUDECODE
// variables that a parent Claude Code session or a developer shell leaves
// behind. A short allow-list keeps the CLAUDE_CODE_* settings people set on
// purpose (for example the Git Bash location on Windows).

const DROP_EXACT = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
  'CLAUDECODE',
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
]);

const KEEP_CLAUDE_CODE = new Set([
  'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_SHELL',
  'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB',
]);

export function sanitizeChildEnv(src: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) {
    if (typeof v !== 'string') continue;
    const K = k.toUpperCase(); // Windows environment names are case-insensitive
    if (DROP_EXACT.has(K)) continue;
    if (K.startsWith('CLAUDE_CODE_') && !KEEP_CLAUDE_CODE.has(K)) continue;
    if (K.startsWith('CLAUDE_AGENT_SDK_')) continue;
    out[k] = v;
  }
  return out;
}

/** Names of variables that look like secrets (for diagnostics: never print values). */
export function looksSecret(name: string): boolean {
  return /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION)/i.test(name);
}
