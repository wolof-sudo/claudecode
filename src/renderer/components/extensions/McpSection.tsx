import { KeyRound, LogOut, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { InspectResult, McpScope, McpServerEntry, McpServerInput } from '../../../shared/types';
import { api } from '../../api';
import { configChanged, loadInspect, toast, useStore } from '../../store';
import { Button, Dropdown, cx } from '../ui';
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, version]);

  const statusOf = (name: string) => live?.mcp.find((m) => m.name === name);
  const pluginServers = (live?.mcp ?? []).filter((m) => !servers?.some((s) => s.name === m.name));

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
        title="MCP servers"
        desc="MCP servers give Claude extra tools (databases, browsers, company systems). Atelier writes them with Claude Code’s own “claude mcp” commands; secrets stay in Claude Code’s config and are never shown here."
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
      {live?.error && <p className="mb-3 text-[13px] text-bad">Status check failed: {live.error}</p>}
      {!servers && <Spinner />}
      {servers && servers.length === 0 && pluginServers.length === 0 && !editing && <Empty>No MCP servers configured{pid ? ' for this project or globally' : ''}.</Empty>}
      <div className="space-y-2">
        {servers?.map((s) => {
          const st = statusOf(s.name);
          return (
            <div key={`${s.scope}-${s.name}`} className="rounded-xl border border-line px-3.5 py-2.5">
              <div className="flex items-center gap-3">
                <StatusDot status={st?.status ?? (checking ? 'pending' : 'unknown')} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[13.5px] font-medium">
                    {s.name} <ScopeBadge scope={s.scope} />
                    <span className="font-mono text-[11px] font-normal text-faint">{s.type}</span>
                  </div>
                  <div className="truncate font-mono text-[11.5px] text-faint" title={s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}>
                    {s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}
                  </div>
                </div>
                <span className="text-[12px] text-muted">{st ? st.status : checking ? 'checking…' : ''}</span>
                {s.type !== 'stdio' && (
                  <>
                    <button
                      type="button"
                      title="Sign in (OAuth)"
                      aria-label={`Sign in to ${s.name}`}
                      disabled={!!busy}
                      onClick={async () => {
                        setBusy(`l-${s.name}`);
                        toast('Your browser opens for the sign-in…');
                        const r = await attempt(() => api.mcp.login(pid, s.name));
                        setBusy(null);
                        if (r) toast(r.ok ? r.message : `Sign-in failed: ${r.message}`);
                        void check(true);
                      }}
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
              {st?.error && <p className="mt-1.5 pl-5 text-[12px] text-bad">{st.error}</p>}
              {st && st.tools.length > 0 && (
                <details className="mt-1.5 pl-5">
                  <summary className="cursor-pointer text-[12px] text-muted">{st.tools.length} tools</summary>
                  <ul className="mt-1 space-y-0.5 text-[12px]">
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
          <div key={`live-${m.name}`} className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-2.5">
            <StatusDot status={m.status} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[13.5px] font-medium">
                {m.name} <ScopeBadge scope={m.source === 'plugin' ? 'plugin' : (m.scope ?? m.source ?? 'other')} />
              </div>
              <div className="text-[11.5px] text-faint">{m.source === 'plugin' ? 'Provided by a plugin (manage it under Plugins)' : `From ${m.scope ?? m.source ?? 'Claude Code'}`}</div>
            </div>
            <span className="text-[12px] text-muted">{m.status}</span>
          </div>
        ))}
      </div>

      {!editing && (
        <Button className="mt-3" onClick={() => startEdit()}>
          <Plus size={14} /> Add server
        </Button>
      )}

      {editing && (
        <div className="mt-4 space-y-3 rounded-xl border border-line-strong bg-raised p-4">
          <div className="flex items-center justify-between">
            <span className="text-[14px] font-semibold">{editing.isNew ? 'New MCP server' : `Edit ${editing.input.replaces}`}</span>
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
                <textarea className={cx(inputCls, 'h-20 py-2 font-mono text-[12.5px]')} value={editing.argsText} onChange={(e) => setEditing({ ...editing, argsText: e.target.value })} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\me\\Documents'} />
              </Field>
              <KvEditor label="Environment variables" rows={editing.env} onChange={(env) => setEditing({ ...editing, env })} />
            </>
          ) : (
            <>
              <Field label="URL">
                <input className={inputCls} value={editing.input.url} onChange={(e) => setEditing({ ...editing, input: { ...editing.input, url: e.target.value } })} placeholder="https://example.com/mcp" />
              </Field>
              <KvEditor label="Headers" rows={editing.headers} onChange={(headers) => setEditing({ ...editing, headers })} />
              <p className="text-[12px] text-faint">Servers that use OAuth need no header: save the server, then use the key button to sign in.</p>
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

function KvEditor({ label, rows, onChange }: { label: string; rows: KV; onChange: (r: KV) => void }) {
  return (
    <div>
      <div className="mb-1 text-[13px] font-medium">{label}</div>
      <div className="space-y-1.5">
        {rows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <input className={cx(inputCls, 'w-[40%] font-mono text-[12.5px]')} value={r.k} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} placeholder="NAME" aria-label={`${label} name`} />
            <input
              type="password"
              autoComplete="off"
              className={cx(inputCls, 'flex-1 font-mono text-[12.5px]')}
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
