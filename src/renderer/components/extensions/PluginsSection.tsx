import { Download, Info, KeyRound, Plus, RefreshCw, Search, Store, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CliResult, PluginCatalog, PluginInfo } from '../../../shared/types';
import { api } from '../../api';
import { configChanged, loadInspect, toast } from '../../store';
import { Button, Dropdown, Toggle, cx } from '../ui';
import { Empty, ProjectPicker, RestrictedNote, ScopeBadge, SectionHeader, Spinner, attempt, inputCls, useScopeProject } from './common';

type Tab = 'installed' | 'discover' | 'marketplaces';
type Scope = 'user' | 'project' | 'local';
const PAGE = 40;

function resultToast(r: CliResult | undefined) {
  if (!r) return;
  toast(r.ok ? r.message : r.message === 'Cancelled' ? 'Cancelled' : `Failed: ${r.message}`);
}

export function PluginsSection() {
  const [pid, setPid] = useScopeProject();
  const [tab, setTab] = useState<Tab>('installed');
  const [cat, setCat] = useState<PluginCatalog | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [details, setDetails] = useState<{ id: string; text: string } | null>(null);
  const [scope, setScope] = useState<Scope>('user');
  const [source, setSource] = useState('');

  const load = async () => {
    setLoading(true);
    const c = await attempt(() => api.plugins.catalog(pid));
    if (c) setCat(c);
    setLoading(false);
  };
  useEffect(() => {
    setCat(null);
    void load();
    if (!pid) setScope('user');
     
  }, [pid]);

  const act = async (key: string, fn: () => Promise<CliResult>) => {
    setBusy(key);
    resultToast(await attempt(fn));
    setBusy(null);
    configChanged();
    await load();
  };

  /** Saves a value a plugin asks for, then asks Claude Code whether the plugin's server connects with it. */
  const saveVariable = async (p: PluginInfo, name: string, value: string) => {
    setBusy(`v-${p.id}`);
    const ok = await attempt(async () => {
      await api.plugins.setVariable(name, value);
      return true;
    });
    if (ok) {
      configChanged();
      await load();
      if (!value) toast(`Removed ${name}`);
      else {
        toast('Saved. Checking the connection…');
        const prefix = `plugin:${p.id.split('@')[0]}:`;
        const servers = ((await loadInspect(pid, true))?.mcp ?? []).filter((m) => m.name.startsWith(prefix));
        const bad = servers.find((m) => m.status !== 'connected');
        if (bad) toast(`${p.name} does not connect yet: ${bad.error ?? bad.status}`);
        else if (servers.length) toast(`${p.name} is connected`);
      }
    }
    setBusy(null);
    return !!ok;
  };

  const installed = (cat?.installed ?? []).filter((p) => !p.builtin);
  const builtin = (cat?.installed ?? []).filter((p) => p.builtin);
  const available = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = cat?.available ?? [];
    return needle ? list.filter((p) => `${p.name} ${p.description} ${p.marketplaceName}`.toLowerCase().includes(needle)) : list;
  }, [cat, q]);

  const scopeOptions = [
    { value: 'user' as Scope, label: 'Install for all projects', hint: 'User scope' },
    ...(pid
      ? [
          { value: 'project' as Scope, label: 'This project, shared', hint: 'Written to .claude/settings.json (committed with the repo)' },
          { value: 'local' as Scope, label: 'This project, only me', hint: 'Written to .claude/settings.local.json' },
        ]
      : []),
  ];

  return (
    <div>
      <SectionHeader
        right={
          <>
            <ProjectPicker value={pid} onChange={setPid} />
            <button type="button" aria-label="Reload" title="Reload" onClick={() => void load()} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
              <RefreshCw size={14} className={cx(loading && 'animate-spin')} />
            </button>
          </>
        }
      />
      <RestrictedNote projectId={pid} />
      <div className="mb-4 inline-flex rounded-lg border border-line bg-bg p-0.5">
        {(
          [
            ['installed', `Installed${cat ? ` (${installed.length})` : ''}`],
            ['discover', 'Discover'],
            ['marketplaces', `Marketplaces${cat ? ` (${cat.marketplaces.length})` : ''}`],
          ] as [Tab, string][]
        ).map(([v, l]) => (
          <button
            key={v}
            type="button"
            onClick={() => setTab(v)}
            className={cx('rounded-md px-3 py-1 text-sm transition-colors', tab === v ? 'bg-raised text-fg shadow-sm' : 'text-muted hover:text-fg')}
          >
            {l}
          </button>
        ))}
      </div>

      {!cat && loading && <Spinner label="Asking Claude Code for plugins…" />}
      {cat?.error && <p className="mb-3 text-sm text-bad">{cat.error}</p>}

      {cat && tab === 'installed' && (
        <div className="space-y-2">
          {installed.length === 0 && <Empty mascot="curious">No plugins installed yet. Find some under Discover.</Empty>}
          {installed.map((p) => (
            <PluginRow
              key={`${p.id}-${p.scope}`}
              p={p}
              busy={busy}
              onToggle={(v) => act(`t-${p.id}`, () => api.plugins.setEnabled(pid, p.id, p.scope as Scope, v))}
              onSetVariable={(name, value) => saveVariable(p, name, value)}
              onUpdate={() => act(`u-${p.id}`, () => api.plugins.update(pid, p.id))}
              onRemove={() => {
                if (!confirm(`Uninstall ${p.name}?`)) return;
                void act(`r-${p.id}`, () => api.plugins.uninstall(pid, p.id, p.scope as Scope));
              }}
              onDetails={async () => {
                const text = await attempt(() => api.plugins.details(pid, p.id));
                if (text != null) setDetails({ id: p.id, text });
              }}
            />
          ))}
          {builtin.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm text-muted">Built into Claude Code ({builtin.length})</summary>
              <div className="mt-2 space-y-1">
                {builtin.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 rounded-lg px-3 py-1.5 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      {p.name} <span className="text-faint">— {p.description}</span>
                    </span>
                    <Toggle label={`Enable ${p.name}`} checked={p.enabled} onChange={(v) => void act(`t-${p.id}`, () => api.plugins.setEnabled(pid, p.id, 'user', v))} />
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {cat && tab === 'discover' && (
        <div>
          <div className="mb-3 flex items-center gap-2">
            <div className="relative flex-1">
              <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setLimit(PAGE);
                }}
                placeholder={`Search ${cat.available.length} plugins…`}
                aria-label="Search plugins"
                className={cx(inputCls, 'pl-8')}
              />
            </div>
            <Dropdown label="Install scope" align="right" value={scope} options={scopeOptions} onChange={setScope} />
          </div>
          {available.length === 0 && <Empty>{cat.available.length ? 'No plugin matches your search.' : 'No marketplace is configured. Add one under Marketplaces.'}</Empty>}
          <div className="space-y-2">
            {available.slice(0, limit).map((p) => (
              <div key={p.pluginId} className="flex items-start gap-3 rounded-lg shadow-[0_0_0_1px_var(--line-strong)] px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {p.name}
                    {p.version && <span className="font-mono text-2xs font-normal text-faint">{p.version}</span>}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-muted">{p.description}</div>
                  <div className="mt-1 truncate text-2xs text-faint" title={p.source}>
                    {p.marketplaceName}
                    {p.source ? ` · ${p.source}` : ''}
                  </div>
                </div>
                <Button disabled={!!busy} onClick={() => void act(`i-${p.pluginId}`, () => api.plugins.install(pid, p.pluginId, scope))}>
                  <Download size={14} /> {busy === `i-${p.pluginId}` ? 'Installing…' : 'Install'}
                </Button>
              </div>
            ))}
          </div>
          {available.length > limit && (
            <div className="mt-3 text-center">
              <Button variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
                Show more ({available.length - limit} left)
              </Button>
            </div>
          )}
        </div>
      )}

      {cat && tab === 'marketplaces' && (
        <div>
          <div className="mb-3 flex gap-2">
            <input
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder="owner/repo, https://… or a folder path"
              aria-label="Marketplace source"
              className={inputCls}
            />
            <Dropdown label="Marketplace scope" align="right" value={scope} options={scopeOptions.map((o) => ({ ...o, label: o.label.replace('Install for', 'Add for') }))} onChange={setScope} />
            <Button
              variant="primary"
              disabled={!source.trim() || !!busy}
              onClick={() =>
                void act('add-market', async () => {
                  const r = await api.plugins.addMarketplace(pid, source.trim(), scope);
                  if (r.ok) setSource('');
                  return r;
                })
              }
            >
              <Plus size={14} /> Add
            </Button>
          </div>
          <div className="space-y-2">
            {cat.marketplaces.length === 0 && <Empty>No extra marketplaces. Claude Code’s own plugin directory is always available under Discover.</Empty>}
            {cat.marketplaces.map((m) => (
              <div key={m.name} className="flex items-center gap-3 rounded-lg shadow-[0_0_0_1px_var(--line-strong)] px-3.5 py-2.5">
                <Store size={16} className="shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{m.name}</div>
                  <div className="truncate font-mono text-2xs text-faint">
                    {m.source} · {m.location}
                  </div>
                </div>
                <button type="button" title="Update catalog" aria-label={`Update ${m.name}`} disabled={!!busy} onClick={() => void act(`mu-${m.name}`, () => api.plugins.updateMarketplace(pid, m.name))} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
                  <RefreshCw size={14} className={cx(busy === `mu-${m.name}` && 'animate-spin')} />
                </button>
                <button
                  type="button"
                  title="Remove marketplace"
                  aria-label={`Remove ${m.name}`}
                  disabled={!!busy}
                  onClick={() => {
                    if (!confirm(`Remove the marketplace ${m.name}? Plugins installed from it stay installed.`)) return;
                    void act(`mr-${m.name}`, () => api.plugins.removeMarketplace(pid, m.name));
                  }}
                  className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-bad"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {details && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/30 p-6" onMouseDown={(e) => e.target === e.currentTarget && setDetails(null)}>
          <div className="fade-in max-h-[80vh] w-[min(640px,90vw)] overflow-hidden rounded-2xl border border-line bg-panel shadow-xl" role="dialog" aria-label={`Details of ${details.id}`}>
            <div className="flex items-center justify-between border-b border-line px-5 py-3">
              <span className="text-sm font-semibold">{details.id}</span>
              <Button variant="ghost" onClick={() => setDetails(null)}>
                Close
              </Button>
            </div>
            <pre className="scroll-thin max-h-[65vh] overflow-auto whitespace-pre-wrap px-5 py-4 font-mono text-xs">{details.text}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

function PluginRow({
  p,
  busy,
  onToggle,
  onSetVariable,
  onUpdate,
  onRemove,
  onDetails,
}: {
  p: PluginInfo;
  busy: string | null;
  onToggle: (v: boolean) => void;
  onSetVariable: (name: string, value: string) => Promise<boolean>;
  onUpdate: () => void;
  onRemove: () => void;
  onDetails: () => void;
}) {
  const missing = p.variables.filter((v) => !v.set);
  const [editing, setEditing] = useState(false);
  const open = editing || (p.enabled && missing.length > 0);
  return (
    <div className={cx('rounded-lg shadow-[0_0_0_1px_var(--line-strong)] px-3.5 py-2.5', !p.enabled && 'opacity-70')}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium">
            {p.name}
            <ScopeBadge scope={p.scope} />
            {p.version && p.version !== 'unknown' && <span className="font-mono text-2xs font-normal text-faint">{p.version}</span>}
          </div>
          <div className="truncate text-xs text-faint">{p.marketplace ? `from ${p.marketplace}` : p.description}</div>
        </div>
        {p.variables.length > 0 && missing.length === 0 && (
          <button type="button" title="Change access keys" aria-label={`Access keys of ${p.name}`} aria-expanded={editing} onClick={() => setEditing((v) => !v)} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
            <KeyRound size={14} />
          </button>
        )}
        <button type="button" title="Details" aria-label={`Details of ${p.name}`} onClick={onDetails} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
          <Info size={14} />
        </button>
        <button type="button" title="Update" aria-label={`Update ${p.name}`} disabled={!!busy} onClick={onUpdate} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
          <RefreshCw size={14} className={cx(busy === `u-${p.id}` && 'animate-spin')} />
        </button>
        <button type="button" title="Uninstall" aria-label={`Uninstall ${p.name}`} disabled={!!busy} onClick={onRemove} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-bad">
          <Trash2 size={14} />
        </button>
        <Toggle label={`Enable ${p.name}`} checked={p.enabled} onChange={onToggle} />
      </div>
      {open && (
        <div className="mt-2.5 space-y-2.5 border-t border-line pt-2.5">
          {missing.length > 0 && <p className="text-xs text-bad">Not working yet: {p.name} needs its own access key.</p>}
          {p.variables.map((v) => (
            <VariableField key={v.name} plugin={p.name} variable={v} busy={!!busy} onSave={onSetVariable} onSaved={() => setEditing(false)} />
          ))}
          <p className="text-2xs leading-snug text-faint">
            Stored encrypted on this computer and passed to Claude Code. Commands Claude runs can read it too, so use a key with only the rights you need.
          </p>
        </div>
      )}
    </div>
  );
}

/** Where to create the key, for variables whose page is known. */
const KEY_PAGES: Record<string, { label: string; url: string }> = {
  GITHUB_PERSONAL_ACCESS_TOKEN: { label: 'Create a token on GitHub', url: 'https://github.com/settings/personal-access-tokens' },
};

function VariableField({
  plugin,
  variable,
  busy,
  onSave,
  onSaved,
}: {
  plugin: string;
  variable: PluginInfo['variables'][number];
  busy: boolean;
  onSave: (name: string, value: string) => Promise<boolean>;
  onSaved: () => void;
}) {
  const [value, setValue] = useState('');
  const page = KEY_PAGES[variable.name];
  const save = async (v: string) => {
    if (!(await onSave(variable.name, v))) return;
    setValue('');
    onSaved();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && !busy) void save(value.trim());
      }}
    >
      <div className="mb-1 flex items-center gap-2 text-2xs">
        <span className="font-mono text-muted">{variable.name}</span>
        {page && (
          <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => void api.openExternal(page.url)}>
            {page.label}
          </button>
        )}
      </div>
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="off"
          className={cx(inputCls, 'font-mono text-xs')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={variable.set ? '•••••• (set)' : 'Paste the key'}
          aria-label={`${variable.name} for ${plugin}`}
        />
        <Button variant="primary" type="submit" disabled={!value.trim() || busy}>
          Save key
        </Button>
        {variable.set && (
          <Button variant="ghost" disabled={busy} onClick={() => void save('')}>
            Remove
          </Button>
        )}
      </div>
    </form>
  );
}
