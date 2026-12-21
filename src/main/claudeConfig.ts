// Where Claude Code keeps its configuration, plus small, safe file helpers that
// the extension managers share. Everything here is plain Node (no Electron), so
// it can be unit-tested on every platform.
//
// Claude Code layout (same on Windows, macOS and Linux):
//   <config dir>          ~/.claude, or $CLAUDE_CONFIG_DIR
//     settings.json       user settings (hooks, permissions, enabledPlugins …)
//     skills/<name>/SKILL.md, agents/<name>.md, commands/<name>.md
//   ~/.claude.json        user + local-scope MCP servers, per-project state
//   <project>/.claude/    project settings.json, settings.local.json, skills, agents, commands
//   <project>/.mcp.json   project-scope MCP servers
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type Scope = 'user' | 'project';
export type SettingsScope = 'user' | 'project' | 'local';

export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.USERPROFILE && process.platform === 'win32' ? env.USERPROFILE : env.HOME || os.homedir();
}

export function userConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(homeDir(env), '.claude');
}

/** ~/.claude.json (or $CLAUDE_CONFIG_DIR/.claude.json when that is set). */
export function globalStateFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ? path.join(path.resolve(env.CLAUDE_CONFIG_DIR), '.claude.json') : path.join(homeDir(env), '.claude.json');
}

/** The `.claude` folder for a scope: the user's config dir or `<project>/.claude`. */
export function scopeDir(scope: Scope, projectPath: string | null, env: NodeJS.ProcessEnv = process.env): string {
  if (scope === 'user') return userConfigDir(env);
  if (!projectPath) throw new Error('A project is required for project scope');
  return path.join(projectPath, '.claude');
}

export function settingsFile(scope: SettingsScope, projectPath: string | null, env: NodeJS.ProcessEnv = process.env): string {
  if (scope === 'user') return path.join(userConfigDir(env), 'settings.json');
  if (!projectPath) throw new Error('A project is required for this scope');
  return path.join(projectPath, '.claude', scope === 'local' ? 'settings.local.json' : 'settings.json');
}

// ------------------------------------------------------------ names & paths

/** Names of skills, agents, commands and MCP servers: no separators, no dots at the start, Windows-safe. */
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export function assertSafeName(name: string, what = 'Name'): string {
  if (!NAME_RE.test(name) || name.includes('..') || WINDOWS_RESERVED.test(name) || /[. ]$/.test(name)) {
    throw new Error(`${what} may only contain letters, digits, "-", "_" and "." (max 64 characters, not starting with "." or ending with "." or a space).`);
  }
  return name;
}

/** True when `child` is inside `parent` (lexically). Works for win32 and posix paths. */
export function isInside(parent: string, child: string, p: typeof path = path): boolean {
  const rel = p.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/**
 * Resolves `rel` inside `root` and refuses anything that escapes it, lexically
 * (`..`, absolute paths, other drives) or through a symbolic link / junction on
 * the way (checked with realpath on the deepest existing ancestor).
 */
export function safeJoin(root: string, rel: string): string {
  if (rel.includes('\0')) throw new Error('Invalid path');
  const abs = path.resolve(root, rel);
  if (!isInside(root, abs)) throw new Error('Path is outside the allowed folder');
  let realRoot: string;
  try {
    realRoot = realpathSync.native(root);
  } catch {
    return abs; // root does not exist yet: nothing on disk can redirect us
  }
  let probe = abs;
  while (!existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  const realProbe = realpathSync.native(probe);
  if (!isInside(realRoot, realProbe)) throw new Error('Path leaves the allowed folder through a link');
  return abs;
}

/** Refuses symbolic links (and junctions) as write targets. */
export function assertNotLink(file: string) {
  try {
    if (lstatSync(file).isSymbolicLink()) throw new Error(`${path.basename(file)} is a link; Atelier does not write through links.`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

// ------------------------------------------------------------------ JSON

export function readJson<T = Record<string, unknown>>(file: string): T | null {
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (!raw.trim()) return null;
  return JSON.parse(raw) as T;
}

/** Atomic write (temp file + rename); refuses to write through a link. */
export function writeFileAtomic(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  assertNotLink(file);
  const tmp = `${file}.atelier-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}

export function writeJson(file: string, value: unknown) {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

/** Read–modify–write of a settings file. Invalid JSON is never overwritten. */
export function updateJson(file: string, fn: (cur: Record<string, unknown>) => Record<string, unknown>) {
  let cur: Record<string, unknown> = {};
  try {
    cur = readJson(file) ?? {};
  } catch (e) {
    throw new Error(`${file} is not valid JSON, so Atelier will not change it: ${(e as Error).message}`);
  }
  if (typeof cur !== 'object' || Array.isArray(cur)) throw new Error(`${file} does not contain a JSON object`);
  writeJson(file, fn(cur));
}

// ----------------------------------------------------------- frontmatter
// Skills, agents and commands are Markdown files with a small YAML header.
// Claude Code's own parser accepts full YAML; Atelier reads and writes the
// subset those files use in practice: `key: value` lines, quoted strings and
// inline lists ([a, b]). Unknown keys are preserved verbatim on save.

export interface FrontMatter {
  data: Record<string, string>;
  /** raw lines of keys Atelier does not edit, kept in order */
  extra: string[];
  body: string;
}

export function parseFrontMatter(text: string): FrontMatter {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(src);
  if (!m) return { data: {}, extra: [], body: src };
  const data: Record<string, string> = {};
  const extra: string[] = [];
  const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):(?:\s(.*))?$/.exec(line);
    if (kv && kv[2] != null && kv[2].trim() !== '' && !/^[|>]/.test(kv[2].trim())) {
      data[kv[1]] = unquote(kv[2].trim());
    } else if (kv) {
      // block values (lists, multi-line strings, nested maps such as `hooks:`)
      // are kept verbatim
      const block = [line];
      while (i + 1 < lines.length && /^(\s+|-\s)/.test(lines[i + 1])) block.push(lines[++i]);
      extra.push(...block);
    } else if (line.trim()) {
      extra.push(line);
    }
  }
  return { data, extra, body: m[2] };
}

function unquote(v: string) {
  if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
    const inner = v.slice(1, -1);
    return v.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  return v;
}

function quoteIfNeeded(v: string) {
  if (v === '' || /^[\s]|[\s]$|^[!&*?|>%@`"'#{[\]-]|: | #|^(true|false|null|yes|no|~)$/i.test(v) || /^[0-9.]+$/.test(v)) {
    return JSON.stringify(v);
  }
  return v;
}

export function serializeFrontMatter(data: Record<string, string | undefined>, body: string, extra: string[] = []): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === '') continue;
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(k)) throw new Error(`Invalid key ${k}`);
    if (/[\r\n]/.test(v)) throw new Error(`"${k}" must be a single line`);
    lines.push(`${k}: ${quoteIfNeeded(v)}`);
  }
  const editedKeys = new Set(Object.keys(data));
  const keptExtra: string[] = [];
  let skipping = false;
  for (const l of extra) {
    const key = /^([A-Za-z][A-Za-z0-9_-]*):/.exec(l)?.[1];
    if (key) skipping = editedKeys.has(key);
    if (!skipping) keptExtra.push(l);
  }
  return `---\n${[...lines, ...keptExtra].join('\n')}\n---\n${body.replace(/\r\n/g, '\n').replace(/^\n+/, '')}${body.endsWith('\n') ? '' : '\n'}`;
}

/** Every raw line of a document's front matter (for keeping keys Atelier does not edit). */
export function frontMatterLines(text: string): string[] {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  return m ? m[1].split('\n').filter((l) => l.trim() !== '') : [];
}

/** "Read, Grep" or "[Read, Grep]" → ['Read', 'Grep'] */
export function parseList(v: string | undefined): string[] {
  if (!v) return [];
  return v
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((s) => unquote(s.trim()))
    .filter(Boolean);
}
