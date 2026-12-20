import { Download, Info, Plus, RefreshCw, Search, Store, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { CliResult, PluginCatalog, PluginInfo } from '../../../shared/types';
import { api } from '../../api';
import { configChanged, toast } from '../../store';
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid]);

  const act = async (key: string, fn: () => Promise<CliResult>) => {
    setBusy(key);
    resultToast(await attempt(fn));
    setBusy(null);
    configChanged();
    await load();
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
        title="Plugins"
        desc="Plugins bundle skills, agents, slash commands, hooks and MCP servers. Atelier uses Claude Code’s own plugin manager; every install is confirmed by you, and code a marketplace wants to run is shown before it runs."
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
            className={cx('rounded-md px-3 py-1 text-[13px] transition-colors', tab === v ? 'bg-raised text-fg shadow-sm' : 'text-muted hover:text-fg')}
          >
            {l}
          </button>
        ))}
      </div>

      {!cat && loading && <Spinner label="Asking Claude Code for plugins…" />}
      {cat?.error && <p className="mb-3 text-[13px] text-bad">{cat.error}</p>}

      {cat && tab === 'installed' && (
        <div className="space-y-2">
          {installed.length === 0 && <Empty>No plugins installed yet. Find some under Discover.</Empty>}
          {installed.map((p) => (
            <PluginRow
              key={`${p.id}-${p.scope}`}
              p={p}
              busy={busy}
              onToggle={(v) => act(`t-${p.id}`, () => api.plugins.setEnabled(pid, p.id, p.scope as Scope, v))}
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
              <summary className="cursor-pointer text-[13px] text-muted">Built into Claude Code ({builtin.length})</summary>
              <div className="mt-2 space-y-1">
                {builtin.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 rounded-lg px-3 py-1.5 text-[13px]">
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
              <div key={p.pluginId} className="flex items-start gap-3 rounded-xl border border-line px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[13.5px] font-medium">
                    {p.name}
                    {p.version && <span className="font-mono text-[11px] font-normal text-faint">{p.version}</span>}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[12.5px] text-muted">{p.description}</div>
                  <div className="mt-1 truncate text-[11.5px] text-faint" title={p.source}>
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
              <div key={m.name} className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-2.5">
                <Store size={16} className="shrink-0 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-medium">{m.name}</div>
                  <div className="truncate font-mono text-[11.5px] text-faint">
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
              <span className="text-[14px] font-semibold">{details.id}</span>
              <Button variant="ghost" onClick={() => setDetails(null)}>
                Close
              </Button>
            </div>
            <pre className="scroll-thin max-h-[65vh] overflow-auto whitespace-pre-wrap px-5 py-4 font-mono text-[12px]">{details.text}</pre>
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
  onUpdate,
  onRemove,
  onDetails,
}: {
  p: PluginInfo;
  busy: string | null;
  onToggle: (v: boolean) => void;
  onUpdate: () => void;
  onRemove: () => void;
  onDetails: () => void;
}) {
  return (
    <div className={cx('flex items-center gap-3 rounded-xl border border-line px-3.5 py-2.5', !p.enabled && 'opacity-70')}>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[13.5px] font-medium">
          {p.name}
          <ScopeBadge scope={p.scope} />
          {p.version && p.version !== 'unknown' && <span className="font-mono text-[11px] font-normal text-faint">{p.version}</span>}
        </div>
        <div className="truncate text-[12px] text-faint">{p.marketplace ? `from ${p.marketplace}` : p.description}</div>
      </div>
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
  );
}
