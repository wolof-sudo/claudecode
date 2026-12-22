import { KeyRound, LogOut, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { InspectResult, McpLiveStatus, McpScope, McpServerEntry, McpServerInput } from '../../../shared/types';
import { api } from '../../api';
import { configChanged, loadInspect, toast, updateSettings, useStore } from '../../store';
import { Button, Dropdown, Toggle, cx } from '../ui';
import { Empty, Field, ProjectPicker, RestrictedNote, ScopeBadge, SectionHeader, Spinner, StatusDot, attempt, inputCls, useScopeProject } from './common';

type KV = { k: string; v: string; stored: boolean }[];

const blank = (scope: McpScope): McpServerInput => ({ name: '', scope, type: 'stdio', command: '', args: [], url: '', env: {}, headers: {} });

export function McpSection() {
  const [pid, setPid] = useScopeProject();
  const [servers, setServers] = useState<McpServerEntry[] | null>(null);
  const [live, setLive] = useState<InspectResult | undefined>();
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<{ input: McpServerInput; env: KV; headers: KV; argsText: string; isNew: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const version = useStore((s) => s.configVersion);
  const settings = useStore((s) => s.settings);

  const load = async () => setServers((await attempt(() => api.mcp.list(pid))) ?? []);
  const check = async (force: boolean) => {
    setChecking(true);
    setLive(await loadInspect(pid, force));
    setChecking(false);
  };
  useEffect(() => {
    setServers(null);
    setLive(undefined);
    void load();
    void check(false);
     
  }, [pid, version]);

  const statusOf = (name: string) => live?.mcp.find((m) => m.name === name);
  const isConnector = (m: McpLiveStatus) => m.source === 'claudeai' || m.scope === 'claudeai';
  const connectors = (live?.mcp ?? []).filter(isConnector);
  const pluginServers = (live?.mcp ?? []).filter((m) => !isConnector(m) && !servers?.some((s) => s.name === m.name));

  const signIn = async (name: string) => {
    setBusy(`l-${name}`);
    toast('Your browser opens for the sign-in…');
    const r = await attempt(() => api.mcp.login(pid, name));
    setBusy(null);
    if (r) toast(r.ok ? r.message : `Sign-in failed: ${r.message}`);
    void check(true);
  };

  const startEdit = (s?: McpServerEntry) => {
    if (!s) {
      setEditing({ input: blank(pid ? 'local' : 'user'), env: [], headers: [], argsText: '', isNew: true });
      return;
    }
    setEditing({
      input: { name: s.name, scope: s.scope, type: (['stdio', 'http', 'sse'].includes(s.type) ? s.type : 'http') as McpServerInput['type'], command: s.command, args: s.args, url: s.url, env: {}, headers: {}, replaces: s.name },
      env: s.envKeys.map((k) => ({ k, v: '', stored: true })),
      headers: s.headerKeys.map((k) => ({ k, v: '', stored: true })),
      argsText: s.args.join('\n'),
      isNew: false,
    });
  };

  const save = async () => {
    if (!editing) return;
    const toRec = (kv: KV) => Object.fromEntries(kv.filter((x) => x.k.trim()).map((x) => [x.k.trim(), x.v]));
    const input: McpServerInput = {
      ...editing.input,
      name: editing.input.name.trim(),
      args: editing.argsText.split('\n').map((a) => a.trim()).filter(Boolean),
      env: editing.input.type === 'stdio' ? toRec(editing.env) : {},
      headers: editing.input.type !== 'stdio' ? toRec(editing.headers) : {},
    };
    if (editing.isNew) delete input.replaces;
    setBusy('save');
    const r = await attempt(() => api.mcp.save(pid, input));
    setBusy(null);
    if (!r) return;
    if (!r.ok) {
      if (r.message !== 'Cancelled') toast(`Failed: ${r.message}`);
      return;
    }
    toast(r.message);
    setEditing(null);
    configChanged();
    await load();
  };

  return (
    <div>
      <SectionHeader
        right={
          <>
            <ProjectPicker value={pid} onChange={setPid} />
            <button type="button" aria-label="Check connections" title="Check connections" onClick={() => void check(true)} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
              <RefreshCw size={14} className={cx(checking && 'animate-spin')} />
            </button>
          </>
        }
      />
      <RestrictedNote projectId={pid} />
      {live?.error && <p className="mb-3 text-sm text-bad">Status check failed: {live.error}</p>}
      {!servers && <Spinner />}
      {servers && servers.length === 0 && pluginServers.length === 0 && !editing && <Empty mascot="curious">No MCP servers configured{pid ? ' for this project or globally' : ''}.</Empty>}
      <div className="space-y-2">
        {servers?.map((s) => {
          const st = statusOf(s.name);
          return (
            <div key={`${s.scope}-${s.name}`} className="rounded-lg shadow-[0_0_0_1px_var(--line-strong)] px-3.5 py-2.5">
              <div className="flex items-center gap-3">
                <StatusDot status={st?.status ?? (checking ? 'pending' : 'unknown')} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {s.name} <ScopeBadge scope={s.scope} />
                    <span className="font-mono text-2xs font-normal text-faint">{s.type}</span>
                  </div>
                  <div className="truncate font-mono text-2xs text-faint" title={s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}>
                    {s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}
                  </div>
                </div>
                <span className="text-xs text-muted">{st ? st.status : checking ? 'checking…' : ''}</span>
                {s.type !== 'stdio' && (
                  <>
                    <button
                      type="button"
                      title="Sign in (OAuth)"
                      aria-label={`Sign in to ${s.name}`}
                      disabled={!!busy}
                      onClick={() => void signIn(s.name)}
                      className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg"
                    >
                      <KeyRound size={14} />
                    </button>
                    <button
                      type="button"
                      title="Sign out"
                      aria-label={`Sign out of ${s.name}`}
                      disabled={!!busy}
                      onClick={async () => {
                        const r = await attempt(() => api.mcp.logout(pid, s.name));
                        if (r) toast(r.ok ? r.message : `Failed: ${r.message}`);
                        void check(true);
                      }}
                      className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg"
                    >
                      <LogOut size={14} />
                    </button>
                  </>
                )}
                <button type="button" title="Edit" aria-label={`Edit ${s.name}`} onClick={() => startEdit(s)} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  title="Remove"
                  aria-label={`Remove ${s.name}`}
                  disabled={!!busy}
                  onClick={async () => {
                    if (!confirm(`Remove the MCP server ${s.name}?`)) return;
                    const r = await attempt(() => api.mcp.remove(pid, s.scope, s.name));
                    if (r) toast(r.ok ? r.message : `Failed: ${r.message}`);
                    configChanged();
                    await load();
                  }}
                  className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-bad"
                >
                  <Trash2 size={14} />
                </button>
              </div>
              {st?.error && <p className="mt-1.5 pl-5 text-xs text-bad">{st.error}</p>}
              {st && st.tools.length > 0 && (
                <details className="mt-1.5 pl-5">
                  <summary className="cursor-pointer text-xs text-muted">{st.tools.length} tools</summary>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {st.tools.map((t) => (
                      <li key={t.name}>
                        <span className="font-mono">{t.name}</span>
                        {t.description && <span className="text-faint"> — {t.description.slice(0, 140)}</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          );
        })}
        {pluginServers.map((m) => (
          <LiveRow key={`live-${m.name}`} m={m} note={m.source === 'plugin' ? 'Provided by a plugin (manage it under Plugins)' : `From ${m.scope ?? m.source ?? 'Claude Code'}`} busy={!!busy} onSignIn={() => void signIn(m.name)} />
        ))}
      </div>

      {!editing && (
        <Button className="mt-3" onClick={() => startEdit()}>
          <Plus size={14} /> Add server
        </Button>
      )}

      {!editing && settings && (
        <section className="mt-8" aria-label="Connectors from claude.ai">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">Connectors from your claude.ai account</div>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Claude Code brings along what you connected on claude.ai (Gmail, Drive …) when you are signed in with that account. Turn off all of them here, or single ones below. This only affects
                Atelier.
              </p>
            </div>
            <Toggle
              label="Use claude.ai connectors"
              checked={settings.claudeAiConnectors}
              onChange={async (v) => {
                await attempt(() => updateSettings({ claudeAiConnectors: v }));
                configChanged();
              }}
            />
          </div>
          {settings.claudeAiConnectors && (
            <div className="mt-3 space-y-2">
              {connectors.map((m) => {
                const on = !settings.disabledConnectors.includes(m.name);
                return (
                  <LiveRow key={m.name} m={m} title={m.name.replace(/^claude\.ai /, '')} note={on ? 'Claude can use it in Atelier' : 'Off in Atelier'} busy={!!busy} onSignIn={() => void signIn(m.name)}>
                    <Toggle
                      label={`Use ${m.name}`}
                      checked={on}
                      onChange={(v) =>
                        void attempt(() => updateSettings({ disabledConnectors: v ? settings.disabledConnectors.filter((n) => n !== m.name) : [...settings.disabledConnectors, m.name] }))
                      }
                    />
                  </LiveRow>
                );
              })}
              {connectors.length === 0 && <p className="text-xs text-faint">{checking ? 'Checking…' : 'None found for the current sign-in.'}</p>}
            </div>
          )}
        </section>
      )}

      {editing && (
        <div className="mt-4 space-y-3 rounded-lg bg-raised p-4 shadow-[0_0_0_1px_var(--line-strong)]">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold">{editing.isNew ? 'New MCP server' : `Edit ${editing.input.replaces}`}</span>
            <button type="button" aria-label="Close" onClick={() => setEditing(null)} className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg">
              <X size={16} />
            </button>
          </div>
          <div className="grid grid-cols-[1fr_auto_auto] gap-2">
            <Field label="Name">
              <input className={inputCls} value={editing.input.name} onChange={(e) => setEditing({ ...editing, input: { ...editing.input, name: e.target.value } })} placeholder="e.g. github" />
            </Field>
            <Field label="Transport">
              <Dropdown
                label="Transport"
                value={editing.input.type}
                options={[
                  { value: 'stdio', label: 'Local program (stdio)' },
                  { value: 'http', label: 'Remote (HTTP)' },
                  { value: 'sse', label: 'Remote (SSE, legacy)' },
                ]}
                onChange={(v) => setEditing({ ...editing, input: { ...editing.input, type: v } })}
              />
            </Field>
            <Field label="Scope">
              <Dropdown
                label="Scope"
                align="right"
                disabled={!editing.isNew}
                value={editing.input.scope}
                options={[
                  { value: 'user', label: 'All projects', hint: 'User scope (~/.claude.json)' },
                  ...(pid
                    ? [
                        { value: 'local' as McpScope, label: 'This project, only me', hint: 'Local scope (~/.claude.json)' },
                        { value: 'project' as McpScope, label: 'This project, shared', hint: '.mcp.json in the project (committed)' },
                      ]
                    : []),
                ]}
                onChange={(v) => setEditing({ ...editing, input: { ...editing.input, scope: v } })}
              />
            </Field>
          </div>
          {editing.input.type === 'stdio' ? (
            <>
              <Field label="Command" hint="The program to start, e.g. npx, uvx, node or a full path. On Windows, npx-based servers may need “cmd” with “/c npx …” as arguments.">
                <input className={inputCls} value={editing.input.command} onChange={(e) => setEditing({ ...editing, input: { ...editing.input, command: e.target.value } })} placeholder="npx" />
              </Field>
              <Field label="Arguments" hint="One per line.">
                <textarea className={cx(inputCls, 'h-20 py-2 font-mono text-xs')} value={editing.argsText} onChange={(e) => setEditing({ ...editing, argsText: e.target.value })} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\Documents'} />
              </Field>
              <KvEditor label="Environment variables" rows={editing.env} onChange={(env) => setEditing({ ...editing, env })} />
            </>
          ) : (
            <>
              <Field label="URL">
                <input className={inputCls} value={editing.input.url} onChange={(e) => setEditing({ ...editing, input: { ...editing.input, url: e.target.value } })} placeholder="https://example.com/mcp" />
              </Field>
              <KvEditor label="Headers" rows={editing.headers} onChange={(headers) => setEditing({ ...editing, headers })} />
              <p className="text-xs text-faint">Servers that use OAuth need no header: save the server, then use the key button to sign in.</p>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={!editing.input.name.trim() || busy === 'save'} onClick={() => void save()}>
              {busy === 'save' ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A server Claude Code reported that is not in the user's own MCP files: from a plugin or from claude.ai. */
function LiveRow({ m, title, note, busy, onSignIn, children }: { m: McpLiveStatus; title?: string; note: string; busy: boolean; onSignIn: () => void; children?: ReactNode }) {
  return (
    <div className="rounded-lg shadow-[0_0_0_1px_var(--line-strong)] px-3.5 py-2.5">
      <div className="flex items-center gap-3">
        <StatusDot status={m.status} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium">
            {title ?? m.name} {!title && <ScopeBadge scope={m.source === 'plugin' ? 'plugin' : (m.scope ?? m.source ?? 'other')} />}
          </div>
          <div className="text-2xs text-faint">{note}</div>
        </div>
        <span className="text-xs text-muted">{m.status}</span>
        {m.status === 'needs-auth' && (
          <button type="button" title="Sign in (OAuth)" aria-label={`Sign in to ${m.name}`} disabled={busy} onClick={onSignIn} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg">
            <KeyRound size={14} />
          </button>
        )}
        {children}
      </div>
      {m.error && <p className="mt-1.5 break-words pl-5 text-xs text-bad">{m.error}</p>}
    </div>
  );
}

function KvEditor({ label, rows, onChange }: { label: string; rows: KV; onChange: (r: KV) => void }) {
  return (
    <div>
      <div className="mb-1 text-sm font-medium">{label}</div>
      <div className="space-y-1.5">
        {rows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <input className={cx(inputCls, 'w-[40%] font-mono text-xs')} value={r.k} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} placeholder="NAME" aria-label={`${label} name`} />
            <input
              type="password"
              autoComplete="off"
              className={cx(inputCls, 'flex-1 font-mono text-xs')}
              value={r.v}
              onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))}
              placeholder={r.stored ? '•••••• (stored, leave empty to keep)' : 'value'}
              aria-label={`${label} value`}
            />
            <button type="button" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))} className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-bad">
              <X size={14} />
            </button>
          </div>
        ))}
        <Button variant="ghost" onClick={() => onChange([...rows, { k: '', v: '', stored: false }])}>
          <Plus size={13} /> Add
        </Button>
      </div>
    </div>
  );
}
