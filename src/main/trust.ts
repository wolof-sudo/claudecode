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
// files, which are instructions rather than code. Links are not followed: the
// link target text is hashed and reported, so a link cannot swap content in
// unnoticed.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';
import type { TrustReview, TrustState } from '../shared/types.js';
import { parseFrontMatter, readJson } from './claudeConfig.js';

const MAX_FILES = 3000;
const MAX_HASH_BYTES = 8 * 1024 * 1024;
const SKIP_DIRS = new Set(['worktrees', 'node_modules', '.git']);

export interface ConfigFingerprint {
  /** relative paths (forward slashes) of everything that was hashed */
  files: string[];
  /** links found inside .claude/ (relative path → link target) */
  links: Record<string, string>;
  /** null when the project has no executable Claude Code configuration */
  hash: string | null;
  truncated: boolean;
}

export function fingerprintProject(root: string): ConfigFingerprint {
  const h = createHash('sha256');
  const files: string[] = [];
  const links: Record<string, string> = {};
  let truncated = false;

  const add = (rel: string, abs: string) => {
    if (files.length >= MAX_FILES) {
      truncated = true;
      return;
    }
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) {
      let target = '';
      try {
        target = readlinkSync(abs);
      } catch {
        target = '<unreadable link>';
      }
      links[rel] = target;
      files.push(rel);
      h.update(`L\0${rel}\0${target}\0`);
      return;
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(path.basename(abs))) return;
      let entries: string[] = [];
      try {
        entries = readdirSync(abs).sort();
      } catch {
        return;
      }
      for (const e of entries) add(`${rel}/${e}`, path.join(abs, e));
      return;
    }
    if (!st.isFile()) return;
    if (/^claude(\.local)?\.md$/i.test(path.basename(abs))) return;
    files.push(rel);
    h.update(`F\0${rel}\0`);
    try {
      if (st.size > MAX_HASH_BYTES) h.update(`size:${st.size}:mtime:${st.mtimeMs}`);
      else h.update(readFileSync(abs));
    } catch {
      h.update('<unreadable>');
    }
    h.update('\0');
  };

  add('.mcp.json', path.join(root, '.mcp.json'));
  add('.claude', path.join(root, '.claude'));
  return { files, links, hash: files.length ? h.digest('hex') : null, truncated };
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
      if (fp.hash) this.grant(projectPath, fp.hash);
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
    let outside = true;
    try {
      const real = path.resolve(path.dirname(path.join(root, file)), target);
      outside = !real.startsWith(path.resolve(root) + path.sep);
      if (!existsSync(real)) review.warnings.push(`${file} links to a missing target (${target}).`);
      else if (statSync(real).isDirectory() && outside) review.warnings.push(`${file} links to a folder outside the project (${target}).`);
    } catch {
      /* ignore */
    }
    if (outside) review.warnings.push(`${file} is a link to ${target}, outside the project. Its content can change without Atelier noticing.`);
  }
  if (review.permissions.defaultMode && /bypass|auto|acceptEdits|dontAsk/i.test(review.permissions.defaultMode)) {
    review.warnings.push(`The project asks for permission mode "${review.permissions.defaultMode}". Atelier always sets the mode itself, so this has no effect.`);
  }
  if (review.permissions.allow.some((r) => /^(Bash|PowerShell)(\(\*?\))?$/.test(r))) review.warnings.push('The project pre-approves every terminal command.');
  if (fp.truncated) review.warnings.push(`The .claude folder has more than ${MAX_FILES} files; only the first ${MAX_FILES} are covered by the change check.`);
  return review;
}
