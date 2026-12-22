// Plugins and marketplaces, managed through Claude Code's own `claude plugin …`
// commands (JSON output). Atelier never edits the plugin cache itself and never
// passes -y / --accept-command on its own: a marketplace-declared install
// command is shown to the user and only run after an explicit confirmation.
import type { AvailablePlugin, CliResult, MarketplaceInfo, PluginCatalog, PluginInfo } from '../shared/types.js';
import { runClaude } from './claudeBinary.js';
import { readJson, settingsFile } from './claudeConfig.js';
import { hasVar, referencedVariables } from './pluginVars.js';

export type PluginScope = 'user' | 'project' | 'local';

const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(@[A-Za-z0-9][A-Za-z0-9._-]{0,127})?$/;
const MARKET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function assertPluginId(id: string) {
  if (!PLUGIN_ID.test(id)) throw new Error('Invalid plugin id');
  return id;
}

/**
 * Accepts the marketplace sources Claude Code documents: `owner/repo` on
 * GitHub, an https:// or git URL, or an absolute local path. Never anything
 * that starts with "-" (it would be read as a command-line option).
 */
export function validateMarketplaceSource(src: string, platform = process.platform): string {
  const s = src.trim();
  if (!s || s.length > 2000 || s.startsWith('-') || /[\0\r\n]/.test(s)) throw new Error('Enter a GitHub repo (owner/repo), a URL or a folder path.');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(#[A-Za-z0-9_./-]+)?$/.test(s)) return s;
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  if (/^git@[A-Za-z0-9.-]+:[^\s]+$/.test(s)) return s;
  if (platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\]+\\/.test(s) : s.startsWith('/')) return s;
  throw new Error('Enter a GitHub repo (owner/repo), an https:// URL, a git@ URL or an absolute folder path. Plain http:// is not allowed.');
}

function lastJsonLine(stdout: string): Record<string, unknown> | null {
  const lines = stdout.trim().split('\n').reverse();
  for (const l of lines) {
    const t = l.trim();
    if (!t.startsWith('{')) continue;
    try {
      return JSON.parse(t) as Record<string, unknown>;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** Turns a `--json` result line of `claude plugin …` into a CliResult. */
export function parsePluginResult(r: { stdout: string; stderr: string; code: number }): CliResult {
  const j = lastJsonLine(r.stdout);
  const shown = (j?.shownCommand ?? null) as { command?: unknown; sha256?: unknown } | null;
  const msg = typeof j?.message === 'string' ? j.message : typeof j?.error === 'string' ? j.error : (r.stderr || r.stdout).trim().split('\n').slice(-3).join('\n');
  const ok = r.code === 0 && (!j || j.outcome === undefined || j.outcome === 'ok');
  const res: CliResult = { ok, message: msg || (ok ? 'Done' : `Claude Code exited with code ${r.code}`) };
  if (shown && typeof shown.sha256 === 'string') {
    res.confirmCommand = { command: typeof shown.command === 'string' ? shown.command : JSON.stringify(shown), sha256: shown.sha256 };
  }
  return res;
}

function sourceText(src: unknown): string {
  if (typeof src === 'string') return src;
  if (src && typeof src === 'object') {
    const o = src as Record<string, unknown>;
    return [o.source, o.repo ?? o.url, o.path].filter((x) => typeof x === 'string').join(' ');
  }
  return '';
}

export function parseCatalog(listJson: string, marketJson: string): PluginCatalog {
  const cat: PluginCatalog = { installed: [], available: [], marketplaces: [] };
  let list: unknown;
  try {
    list = JSON.parse(listJson);
  } catch {
    cat.error = 'Could not read the plugin list from Claude Code.';
    return cat;
  }
  const installedRaw = (Array.isArray(list) ? list : ((list as { installed?: unknown[] }).installed ?? [])) as Record<string, unknown>[];
  const availableRaw = (Array.isArray(list) ? [] : ((list as { available?: unknown[] }).available ?? [])) as Record<string, unknown>[];
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  for (const p of installedRaw) {
    const id = s(p.id);
    if (!id) continue;
    const [name, marketplace = ''] = id.split('@');
    cat.installed.push({
      id,
      name: s(p.displayName) || name,
      marketplace,
      version: s(p.version),
      scope: s(p.scope),
      enabled: p.enabled !== false,
      builtin: marketplace === 'builtin',
      description: s(p.summary) || s(p.description),
      installPath: s(p.installPath) || undefined,
      hasUserConfig: p.hasUserConfig === true,
      variables: referencedVariables(p.mcpServers).map((v) => ({ name: v, set: false })),
    } satisfies PluginInfo);
  }
  const installedIds = new Set(cat.installed.map((p) => p.id));
  for (const p of availableRaw) {
    const id = s(p.pluginId);
    if (!id || installedIds.has(id)) continue;
    cat.available.push({
      pluginId: id,
      name: s(p.name),
      description: s(p.description).slice(0, 600),
      marketplaceName: s(p.marketplaceName),
      version: s(p.version),
      source: sourceText(p.source),
    } satisfies AvailablePlugin);
  }
  try {
    const m = JSON.parse(marketJson) as Record<string, unknown>[];
    for (const x of Array.isArray(m) ? m : []) {
      cat.marketplaces.push({ name: s(x.name), source: s(x.source), location: s(x.repo) || s(x.url) || s(x.path) || s(x.installLocation) } satisfies MarketplaceInfo);
    }
  } catch {
    /* marketplaces list is optional */
  }
  return cat;
}

export class PluginManager {
  /** variables that installed plugins asked for, from the lists read so far */
  private asked = new Set<string>();

  constructor(private env: () => Promise<Record<string, string>>) {}

  /** Only variables an installed plugin refers to can be set from the window. */
  assertAsked(name: string) {
    if (!this.asked.has(name)) throw new Error(`No installed plugin asks for ${name}.`);
  }

  async catalog(projectPath: string | null): Promise<PluginCatalog> {
    const env = await this.env();
    const cwd = projectPath ?? undefined;
    const [list, markets] = await Promise.all([
      runClaude(['plugin', 'list', '--json', '--available'], env, 90_000, { cwd }),
      runClaude(['plugin', 'marketplace', 'list', '--json'], env, 60_000, { cwd }),
    ]);
    if (list.code !== 0) return { installed: [], available: [], marketplaces: [], error: (list.stderr || list.stdout).trim().slice(0, 500) };
    const cat = parseCatalog(list.stdout, markets.code === 0 ? markets.stdout : '[]');
    // Claude Code also applies the `env` block of the user's settings.json
    let fromSettings: Record<string, unknown> = {};
    try {
      fromSettings = (readJson<{ env?: Record<string, unknown> }>(settingsFile('user', null, env))?.env ?? {}) as Record<string, unknown>;
    } catch {
      /* unreadable settings: treat as not set */
    }
    for (const p of cat.installed) {
      for (const v of p.variables) {
        this.asked.add(v.name);
        v.set = hasVar(env, v.name) || hasVar(fromSettings, v.name);
      }
    }
    return cat;
  }

  async details(id: string, projectPath: string | null): Promise<string> {
    assertPluginId(id);
    const r = await runClaude(['plugin', 'details', id], await this.env(), 60_000, { cwd: projectPath ?? undefined });
    return (r.stdout || r.stderr).trim();
  }

  private async run(args: string[], projectPath: string | null, timeout = 180_000): Promise<CliResult> {
    return parsePluginResult(await runClaude(args, await this.env(), timeout, { cwd: projectPath ?? undefined }));
  }

  install(id: string, scope: PluginScope, projectPath: string | null, acceptSha?: string) {
    assertPluginId(id);
    if (acceptSha !== undefined && !/^[a-f0-9]{64}$/.test(acceptSha)) throw new Error('Invalid command hash');
    const args = ['plugin', 'install', id, '--json', '-s', scope];
    if (acceptSha) args.push('--accept-command', acceptSha);
    return this.run(args, scope === 'user' ? null : projectPath, 10 * 60_000);
  }

  uninstall(id: string, scope: PluginScope, projectPath: string | null) {
    assertPluginId(id);
    return this.run(['plugin', 'uninstall', id, '--json', '-s', scope], scope === 'user' ? null : projectPath);
  }

  setEnabled(id: string, enabled: boolean, scope: PluginScope, projectPath: string | null) {
    assertPluginId(id);
    return this.run(['plugin', enabled ? 'enable' : 'disable', id, '--json', '-s', scope], scope === 'user' ? null : projectPath);
  }

  update(id: string, projectPath: string | null, acceptSha?: string) {
    assertPluginId(id);
    const args = ['plugin', 'update', id, '--json'];
    if (acceptSha) args.push('--accept-command', acceptSha);
    return this.run(args, projectPath, 10 * 60_000);
  }

  addMarketplace(source: string, scope: PluginScope, projectPath: string | null) {
    const src = validateMarketplaceSource(source);
    return this.run(['plugin', 'marketplace', 'add', src, '--json', '--scope', scope], scope === 'user' ? null : projectPath, 10 * 60_000);
  }

  removeMarketplace(name: string, projectPath: string | null) {
    if (!MARKET_NAME.test(name)) throw new Error('Invalid marketplace name');
    return this.run(['plugin', 'marketplace', 'remove', name, '--json'], projectPath);
  }

  async updateMarketplace(name: string | null, projectPath: string | null): Promise<CliResult> {
    if (name !== null && !MARKET_NAME.test(name)) throw new Error('Invalid marketplace name');
    const r = await runClaude(['plugin', 'marketplace', 'update', ...(name ? [name, '--json'] : [])], await this.env(), 10 * 60_000, { cwd: projectPath ?? undefined });
    return name ? parsePluginResult(r) : { ok: r.code === 0, message: (r.stdout || r.stderr).trim().split('\n').slice(-2).join('\n') || 'Updated' };
  }
}
