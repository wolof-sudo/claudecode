// MCP server configuration.
//
// Reading: straight from the files Claude Code uses (~/.claude.json for user and
// local scope, <project>/.mcp.json for project scope). Secret values (env vars,
// headers) never leave the main process; the renderer only sees their names.
// Writing: through Claude Code's own `claude mcp add-json` / `claude mcp remove`
// (JSON passed on stdin, so secrets do not appear in a process list).
// Live status (connected / failed / needs-auth + tool list): AgentManager.inspect()
// asks a real Claude Code session via the SDK's mcpServerStatus().
import path from 'node:path';
import type { CliResult, McpScope, McpServerEntry, McpServerInput } from '../shared/types.js';
import { assertSafeName, globalStateFile, readJson } from './claudeConfig.js';
import { runClaude } from './claudeBinary.js';

type RawServer = Record<string, unknown>;

/** Claude Code keys ~/.claude.json `projects` by path; match it case- and separator-insensitively on Windows. */
export function findProjectEntry<T>(projects: Record<string, T> | undefined, projectPath: string, platform = process.platform): T | undefined {
  if (!projects) return undefined;
  const norm = (p: string) => {
    const n = p.replace(/\\/g, '/').replace(/\/+$/, '');
    return platform === 'win32' ? n.toLowerCase() : n;
  };
  const want = norm(platform === 'win32' ? path.win32.resolve(projectPath) : path.posix.resolve(projectPath));
  for (const [k, v] of Object.entries(projects)) if (norm(k) === want) return v;
  return undefined;
}

function toEntry(name: string, scope: McpScope, c: RawServer): McpServerEntry {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const type = str(c.type) || (c.url ? 'http' : 'stdio');
  return {
    name,
    scope,
    type,
    command: str(c.command),
    args: Array.isArray(c.args) ? c.args.filter((a): a is string => typeof a === 'string') : [],
    url: redactUrl(str(c.url)),
    envKeys: c.env && typeof c.env === 'object' ? Object.keys(c.env) : [],
    headerKeys: c.headers && typeof c.headers === 'object' ? Object.keys(c.headers) : [],
  };
}

/** Strips credentials from a URL before it is shown (user:pass@ and token-like query values). */
export function redactUrl(u: string): string {
  if (!u) return u;
  try {
    const url = new URL(u);
    if (url.username || url.password) {
      url.username = url.username ? '•••' : '';
      url.password = '';
    }
    for (const k of [...url.searchParams.keys()]) if (/key|token|secret|auth|sig|password/i.test(k)) url.searchParams.set(k, '•••');
    return url.toString();
  } catch {
    return u;
  }
}

interface GlobalState {
  mcpServers?: Record<string, RawServer>;
  projects?: Record<string, { mcpServers?: Record<string, RawServer>; enabledMcpjsonServers?: string[]; disabledMcpjsonServers?: string[] }>;
}

function rawServers(projectPath: string | null, env: NodeJS.ProcessEnv): Record<McpScope, Record<string, RawServer>> {
  let g: GlobalState | null = null;
  try {
    g = readJson<GlobalState>(globalStateFile(env));
  } catch {
    g = null;
  }
  const local = projectPath ? (findProjectEntry(g?.projects, projectPath)?.mcpServers ?? {}) : {};
  let project: Record<string, RawServer> = {};
  if (projectPath) {
    try {
      project = readJson<{ mcpServers?: Record<string, RawServer> }>(path.join(projectPath, '.mcp.json'))?.mcpServers ?? {};
    } catch {
      project = {};
    }
  }
  return { user: g?.mcpServers ?? {}, local, project };
}

export function listMcpServers(projectPath: string | null, env: NodeJS.ProcessEnv = process.env): McpServerEntry[] {
  const raw = rawServers(projectPath, env);
  const out: McpServerEntry[] = [];
  for (const scope of ['local', 'project', 'user'] as McpScope[]) {
    for (const [name, c] of Object.entries(raw[scope])) if (c && typeof c === 'object') out.push(toEntry(name, scope, c));
  }
  return out;
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,100}$/;

/** Builds the JSON config for `claude mcp add-json`, keeping stored secrets for empty fields. */
export function buildServerConfig(input: McpServerInput, previous: RawServer | undefined): RawServer {
  assertSafeName(input.name, 'Server name');
  const keep = (field: 'env' | 'headers', given: Record<string, string>, nameRe: RegExp) => {
    const prev = (previous?.[field] ?? {}) as Record<string, string>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(given)) {
      if (!nameRe.test(k)) throw new Error(`Invalid ${field === 'env' ? 'variable' : 'header'} name: ${k}`);
      if (/[\r\n\0]/.test(v)) throw new Error(`${k} must be a single line`);
      out[k] = v === '' && typeof prev[k] === 'string' ? prev[k] : v;
    }
    return out;
  };
  if (input.type === 'stdio') {
    if (!input.command.trim()) throw new Error('A command is required.');
    if (input.args.length > 100 || input.args.some((a) => a.length > 4000 || a.includes('\0'))) throw new Error('Invalid arguments');
    const env = keep('env', input.env, ENV_NAME);
    return { type: 'stdio', command: input.command.trim(), args: input.args, ...(Object.keys(env).length ? { env } : {}) };
  }
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error('Enter a valid URL.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) {
    throw new Error('Remote servers must use https:// (http:// only for localhost).');
  }
  const headers = keep('headers', input.headers, HEADER_NAME);
  return { type: input.type, url: url.toString(), ...(Object.keys(headers).length ? { headers } : {}) };
}

/** The directory Claude Code must run in so that local/project scope point at the right project. */
function cwdFor(scope: McpScope, projectPath: string | null): string | undefined {
  if (scope === 'user') return undefined;
  if (!projectPath) throw new Error('Choose a project for this scope.');
  return projectPath;
}

function cliResult(r: { stdout: string; stderr: string; code: number }, ok: string): CliResult {
  const text = (r.stdout + '\n' + r.stderr).trim();
  return r.code === 0 ? { ok: true, message: text.split('\n')[0] || ok } : { ok: false, message: text || `Claude Code exited with code ${r.code}` };
}

export async function saveMcpServer(projectPath: string | null, input: McpServerInput, env: Record<string, string>): Promise<CliResult> {
  const raw = rawServers(projectPath, env);
  const prevName = input.replaces ?? input.name;
  const previous = raw[input.scope][prevName];
  const config = buildServerConfig(input, previous);
  const cwd = cwdFor(input.scope, projectPath);
  if (input.replaces === undefined && raw[input.scope][input.name]) return { ok: false, message: `A server named "${input.name}" already exists in this scope.` };
  if (previous) {
    const rm = await runClaude(['mcp', 'remove', '-s', input.scope, prevName], env, 30_000, { cwd });
    if (rm.code !== 0) return cliResult(rm, '');
  }
  const add = await runClaude(['mcp', 'add-json', '-s', input.scope, input.name, '-'], env, 30_000, { cwd, input: JSON.stringify(config) });
  if (add.code !== 0 && previous) {
    // put the old definition back so a failed edit does not lose the server
    await runClaude(['mcp', 'add-json', '-s', input.scope, prevName, '-'], env, 30_000, { cwd, input: JSON.stringify(previous) });
  }
  return cliResult(add, `Saved ${input.name}`);
}

export async function removeMcpServer(projectPath: string | null, scope: McpScope, name: string, env: Record<string, string>): Promise<CliResult> {
  assertSafeName(name, 'Server name');
  return cliResult(await runClaude(['mcp', 'remove', '-s', scope, name], env, 30_000, { cwd: cwdFor(scope, projectPath) }), `Removed ${name}`);
}

/** Plugin servers and claude.ai connectors have names such as "plugin:slack:slack" or "claude.ai Slack". */
function assertServerName(name: string) {
  if (!name || name.startsWith('-') || /\p{Cc}/u.test(name)) throw new Error('Invalid server name');
}

/** OAuth sign-in for an HTTP/SSE server: Claude Code opens the browser and waits for the redirect. */
export async function loginMcpServer(projectPath: string | null, name: string, env: Record<string, string>): Promise<CliResult> {
  assertServerName(name);
  return cliResult(await runClaude(['mcp', 'login', name], env, 5 * 60_000, { cwd: projectPath ?? undefined }), `Signed in to ${name}`);
}

export async function logoutMcpServer(projectPath: string | null, name: string, env: Record<string, string>): Promise<CliResult> {
  assertServerName(name);
  return cliResult(await runClaude(['mcp', 'logout', name], env, 30_000, { cwd: projectPath ?? undefined }), `Signed out of ${name}`);
}
