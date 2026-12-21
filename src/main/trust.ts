// Project trust gate.
//
// Claude Code runs hooks, starts MCP servers and applies permission rules from
// a project's `.claude/` folder and `.mcp.json` without asking when it is driven
// through the Agent SDK (verified with the bundled binary; see SECURITY.md).
// Atelier therefore treats every project that contains such configuration as
// untrusted until the user approves it, and asks again when any of it changes.
//
// The fingerprint covers `.mcp.json` and every file below `.claude/` (skills,
// agents and commands can carry hooks and shell snippets too), except CLAUDE.md
// files, which are instructions rather than code.
//
// Links: Claude Code follows them, so the fingerprint does too. The link itself
// (its target text) and the content it points to are both hashed, so changing
// the target file, re-pointing the link, or swapping a file for a link all
// change the hash. Broken links and link cycles hash as a fixed marker (if the
// target appears later, the hash changes). Content outside the project is
// hashed as well and flagged in the review.
//
// Fail closed: if anything cannot be read (permission denied, special files,
// too many files, too many bytes), the fingerprint is marked incomplete and the
// project can never be trusted in that state. A partial check is never treated
// as a complete one.
//
// Not covered (documented in SECURITY.md): files elsewhere in the repository
// that a configured hook or server runs (e.g. `node scripts/hook.js`), and
// `.claude/worktrees`, `node_modules`, `.git` below `.claude/`.
import { createHash, type Hash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { TrustReview, TrustState } from '../shared/types.js';
import { parseFrontMatter, readJson } from './claudeConfig.js';

export const MAX_FILES = 3000;
export const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const SKIP_DIRS = new Set(['worktrees', 'node_modules', '.git']);
const INSTRUCTIONS = /^claude(\.local)?\.md$/i;

export interface ConfigFingerprint {
  /** relative paths (forward slashes) of everything that was hashed */
  files: string[];
  /** links found inside .claude/ (relative path → link target) */
  links: Record<string, string>;
  /** links whose real target lies outside the project folder */
  outside: string[];
  /** null when the project has no executable Claude Code configuration */
  hash: string | null;
  /** the file limit was hit (then `incomplete` is non-empty too) */
  truncated: boolean;
  /** why the check could not cover everything; non-empty = can never be trusted */
  incomplete: string[];
}

function hashFile(h: Hash, abs: string, budget: { bytes: number }): boolean {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) return true;
      budget.bytes -= n;
      if (budget.bytes < 0) return false;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

export function fingerprintProject(root: string, maxFiles = MAX_FILES): ConfigFingerprint {
  const h = createHash('sha256');
  const files: string[] = [];
  const links: Record<string, string> = {};
  const outside: string[] = [];
  const incomplete: string[] = [];
  const budget = { bytes: MAX_TOTAL_BYTES };
  let truncated = false;
  let rootReal = path.resolve(root);
  try {
    rootReal = realpathSync.native(root);
  } catch {
    /* project folder gone: nothing to hash below */
  }
  const inside = (real: string) => {
    const r = path.relative(rootReal, real);
    return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
  };
  const fail = (rel: string, why: string) => {
    incomplete.push(`${rel}: ${why}`);
    h.update(`X\0${rel}\0${why}\0`);
  };
  const count = (rel: string) => {
    if (files.length >= maxFiles) {
      if (!truncated) fail(rel, `more than ${maxFiles} files`);
      truncated = true;
      return false;
    }
    files.push(rel);
    return true;
  };

  /** hashes `abs` (already resolved through links) as `rel`; `seen` holds real paths of folders on the current path */
  const visit = (rel: string, abs: string, seen: Set<string>, top: boolean) => {
    if (truncated) return;
    let st;
    try {
      st = lstatSync(abs);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' && top) return; // .mcp.json / .claude simply not there
      if (code === 'ENOENT') return fail(rel, 'vanished while checking');
      return fail(rel, `cannot be read (${code ?? 'error'})`);
    }
    if (st.isSymbolicLink()) {
      let target = '';
      try {
        target = readlinkSync(abs);
      } catch (e) {
        return fail(rel, `link cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
      }
      links[rel] = target;
      if (!count(rel)) return;
      h.update(`L\0${rel}\0${target}\0`);
      let real: string;
      try {
        real = realpathSync.native(abs);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // a dangling link or a cycle: Claude Code cannot load anything through it
        if (code === 'ENOENT' || code === 'ENOTDIR') return void h.update('broken\0');
        if (code === 'ELOOP') return void h.update('loop\0');
        return fail(rel, `link target cannot be read (${code ?? 'error'})`);
      }
      if (!inside(real)) outside.push(rel);
      if (seen.has(real)) return void h.update('loop\0');
      h.update('->\0');
      return followed(rel, real, seen);
    }
    followed(rel, abs, seen, st);
  };

  const followed = (rel: string, abs: string, seen: Set<string>, lst?: ReturnType<typeof statSync>) => {
    let st = lst;
    if (!st) {
      try {
        st = statSync(abs);
      } catch (e) {
        return fail(rel, `cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
      }
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(path.basename(rel))) return;
      let real = abs;
      try {
        real = realpathSync.native(abs);
      } catch {
        /* keep abs */
      }
      if (seen.has(real)) return void h.update(`D\0${rel}\0loop\0`);
      let entries: string[];
      try {
        // CLAUDE.md files are instructions, not code: they never affect the hash
        entries = readdirSync(abs)
          .filter((e) => !INSTRUCTIONS.test(e))
          .sort();
      } catch (e) {
        return fail(rel, `folder cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
      }
      h.update(`D\0${rel}\0${entries.length}\0`);
      const next = new Set(seen).add(real);
      for (const e of entries) visit(`${rel}/${e}`, path.join(abs, e), next, false);
      return;
    }
    if (!st.isFile()) return fail(rel, 'not a regular file or folder');
    if (INSTRUCTIONS.test(path.basename(rel))) return;
    if (!count(rel)) return;
    h.update(`F\0${rel}\0${st.size}\0`);
    try {
      if (!hashFile(h, abs, budget)) return fail(rel, `configuration is larger than ${MAX_TOTAL_BYTES / 1024 / 1024} MB in total`);
    } catch (e) {
      return fail(rel, `cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
    h.update('\0');
  };

  visit('.mcp.json', path.join(root, '.mcp.json'), new Set(), true);
  visit('.claude', path.join(root, '.claude'), new Set(), true);
  const any = files.length > 0 || incomplete.length > 0;
  return { files, links, outside, hash: any ? h.digest('hex') : null, truncated, incomplete };
}

export interface TrustKv {
  getKv(key: string): string | null;
  setKv(key: string, value: string): void;
  deleteKv(key: string): void;
}

const key = (p: string) => `trust:${p}`;
const metaKey = (p: string) => `trustMeta:${p}`;

/** Normalises a project path for trust records (case-insensitive on Windows). */
export function trustId(projectPath: string): string {
  const r = path.resolve(projectPath);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

export class TrustStore {
  /** user said "Don't trust" for this exact configuration during this app run */
  private declined = new Set<string>();

  constructor(private kv: TrustKv) {}

  state(projectPath: string, fp = fingerprintProject(projectPath)): TrustState {
    if (!fp.hash) return { status: 'none', hash: null, trustedAt: null };
    // a configuration that could not be checked completely is never trusted
    if (fp.incomplete.length) return { status: 'incomplete', hash: fp.hash, trustedAt: null, incomplete: fp.incomplete };
    const id = trustId(projectPath);
    // the audit patch stored trust under the raw path; accept that too
    const stored = this.kv.getKv(key(id)) ?? this.kv.getKv(key(projectPath));
    let trustedAt: number | null = null;
    try {
      trustedAt = (JSON.parse(this.kv.getKv(metaKey(id)) ?? '{}') as { at?: number }).at ?? null;
    } catch {
      trustedAt = null;
    }
    if (stored === fp.hash) return { status: 'trusted', hash: fp.hash, trustedAt };
    return { status: stored ? 'changed' : 'untrusted', hash: fp.hash, trustedAt: null };
  }

  isTrusted(projectPath: string): boolean {
    const s = this.state(projectPath);
    return s.status === 'none' || s.status === 'trusted';
  }

  /** Records trust for exactly this configuration (hash). */
  grant(projectPath: string, hash: string) {
    const id = trustId(projectPath);
    this.kv.setKv(key(id), hash);
    this.kv.setKv(metaKey(id), JSON.stringify({ at: Date.now() }));
    this.declined.delete(`${id}\0${hash}`);
  }

  revoke(projectPath: string) {
    const id = trustId(projectPath);
    this.kv.deleteKv(key(id));
    this.kv.deleteKv(metaKey(id));
    if (id !== projectPath) this.kv.deleteKv(key(projectPath));
  }

  decline(projectPath: string, hash: string) {
    this.declined.add(`${trustId(projectPath)}\0${hash}`);
  }

  wasDeclined(projectPath: string, hash: string) {
    return this.declined.has(`${trustId(projectPath)}\0${hash}`);
  }

  /**
   * Runs a change that Atelier itself makes to a project's configuration on
   * the user's behalf (e.g. saving a skill). If the project was trusted before,
   * the new configuration stays trusted; an untrusted project stays untrusted.
   */
  afterOwnWrite<T>(projectPath: string, fn: () => T): T {
    const wasTrusted = this.state(projectPath).status === 'trusted';
    const r = fn();
    if (wasTrusted) {
      const fp = fingerprintProject(projectPath);
      if (fp.hash && !fp.incomplete.length) this.grant(projectPath, fp.hash);
    }
    return r;
  }
}

// --------------------------------------------------------------- review

/** A readable summary of what trusting a project would allow to run. */
export function reviewProject(root: string, fp = fingerprintProject(root)): TrustReview {
  const review: TrustReview = {
    files: fp.files,
    links: Object.entries(fp.links).map(([file, target]) => ({ file, target })),
    hooks: [],
    mcpServers: [],
    permissions: { allow: [], ask: [], deny: [], defaultMode: null, additionalDirectories: [] },
    envKeys: [],
    plugins: [],
    marketplaces: [],
    helpers: [],
    skills: [],
    agents: [],
    commands: [],
    warnings: [],
    truncated: fp.truncated,
    incomplete: fp.incomplete,
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

  for (const name of ['settings.json', 'settings.local.json']) {
    const file = `.claude/${name}`;
    let s: Record<string, unknown> | null = null;
    try {
      s = readJson(path.join(root, '.claude', name));
    } catch (e) {
      review.warnings.push(`${file} is not valid JSON (${(e as Error).message}); Claude Code may ignore it.`);
    }
    if (!s) continue;
    const hooks = (s.hooks ?? {}) as Record<string, unknown>;
    for (const [event, groups] of Object.entries(hooks)) {
      for (const g of Array.isArray(groups) ? groups : []) {
        const grp = g as { matcher?: unknown; hooks?: unknown };
        for (const hk of Array.isArray(grp.hooks) ? grp.hooks : []) {
          const o = hk as Record<string, unknown>;
          review.hooks.push({
            file,
            event,
            matcher: str(grp.matcher) || null,
            type: str(o.type) || 'command',
            command: str(o.command) || str(o.url) || str(o.prompt) || JSON.stringify(o),
          });
        }
      }
    }
    const perms = (s.permissions ?? {}) as Record<string, unknown>;
    review.permissions.allow.push(...strs(perms.allow));
    review.permissions.ask.push(...strs(perms.ask));
    review.permissions.deny.push(...strs(perms.deny));
    review.permissions.additionalDirectories.push(...strs(perms.additionalDirectories));
    if (str(perms.defaultMode)) review.permissions.defaultMode = str(perms.defaultMode);
    if (s.env && typeof s.env === 'object') review.envKeys.push(...Object.keys(s.env as object));
    if (s.enabledPlugins && typeof s.enabledPlugins === 'object') {
      for (const [id, on] of Object.entries(s.enabledPlugins as Record<string, unknown>)) if (on) review.plugins.push(id);
    }
    if (s.extraKnownMarketplaces && typeof s.extraKnownMarketplaces === 'object') review.marketplaces.push(...Object.keys(s.extraKnownMarketplaces as object));
    for (const k of ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper']) if (str(s[k])) review.helpers.push({ file, key: k, command: str(s[k]) });
    const sl = s.statusLine as { command?: unknown } | undefined;
    if (sl && str(sl.command)) review.helpers.push({ file, key: 'statusLine', command: str(sl.command) });
    if (s.enableAllProjectMcpServers === true) review.warnings.push(`${file} approves every server in .mcp.json (enableAllProjectMcpServers).`);
  }

  try {
    const mcp = readJson<{ mcpServers?: Record<string, Record<string, unknown>> }>(path.join(root, '.mcp.json'));
    for (const [name, cfg] of Object.entries(mcp?.mcpServers ?? {})) {
      const type = str(cfg.type) || (cfg.url ? 'http' : 'stdio');
      review.mcpServers.push({
        name,
        type,
        target: type === 'stdio' ? [str(cfg.command), ...strs(cfg.args)].join(' ').trim() : str(cfg.url),
        envKeys: cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [],
      });
    }
  } catch (e) {
    review.warnings.push(`.mcp.json is not valid JSON (${(e as Error).message}).`);
  }

  const list = (dir: string) => {
    try {
      return readdirSync(path.join(root, '.claude', dir)).sort();
    } catch {
      return [];
    }
  };
  const fmHooks = (file: string) => {
    try {
      const fm = parseFrontMatter(readFileSync(file, 'utf8'));
      if (fm.extra.some((l) => /^hooks:/.test(l)) || fm.data.hooks) review.warnings.push(`${path.relative(root, file).split(path.sep).join('/')} defines its own hooks.`);
      if (/!`[^`]+`/.test(fm.body)) review.warnings.push(`${path.relative(root, file).split(path.sep).join('/')} runs shell commands when it is used (!\`…\`).`);
    } catch {
      /* unreadable files are listed in files[] anyway */
    }
  };
  for (const d of list('skills')) {
    const f = path.join(root, '.claude', 'skills', d, 'SKILL.md');
    if (existsSync(f)) {
      review.skills.push(d);
      fmHooks(f);
      try {
        if (readdirSync(path.join(root, '.claude', 'skills', d)).some((x) => /\.(sh|ps1|bat|cmd|py|js|mjs|exe)$/i.test(x))) review.warnings.push(`Skill "${d}" ships scripts.`);
      } catch {
        /* ignore */
      }
    }
  }
  for (const f of list('agents')) {
    if (!f.endsWith('.md')) continue;
    review.agents.push(f.replace(/\.md$/, ''));
    fmHooks(path.join(root, '.claude', 'agents', f));
  }
  for (const f of list('commands')) {
    if (!f.endsWith('.md')) continue;
    review.commands.push(f.replace(/\.md$/, ''));
    fmHooks(path.join(root, '.claude', 'commands', f));
  }

  for (const { file, target } of review.links) {
    let real: string | null = null;
    try {
      real = realpathSync.native(path.join(root, file));
    } catch {
      real = null;
    }
    if (!real) review.warnings.push(`${file} links to a missing target (${target}).`);
    else if (fp.outside.includes(file)) review.warnings.push(`${file} is a link to ${target}, outside the project. Its content is part of the check, but other programs can change it.`);
  }
  if (review.permissions.defaultMode && /bypass|auto|acceptEdits|dontAsk/i.test(review.permissions.defaultMode)) {
    review.warnings.push(`The project asks for permission mode "${review.permissions.defaultMode}". Atelier always sets the mode itself, so this has no effect.`);
  }
  if (review.permissions.allow.some((r) => /^(Bash|PowerShell)(\(\*?\))?$/.test(r))) review.warnings.push('The project pre-approves every terminal command.');
  if (fp.incomplete.length) review.warnings.unshift(`Atelier could not check this configuration completely, so it cannot be trusted: ${fp.incomplete.slice(0, 5).join('; ')}${fp.incomplete.length > 5 ? ' …' : ''}`);
  return review;
}
