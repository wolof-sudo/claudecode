import { ExternalLink, FolderOpen, Loader2, RefreshCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppInfo, Policy, Project } from '../../shared/types';
import { api } from '../api';
import { errMsg, refreshAuth, refreshProjects, setState, toast, updateSettings, useStore } from '../store';
import { useModelControls } from './Header';
import { Button, Dropdown, Toggle, cx } from './ui';

const SECTIONS = [
  ['general', 'General'],
  ['appearance', 'Appearance'],
  ['account', 'Account'],
  ['models', 'Models'],
  ['effort', 'Thinking effort'],
  ['permissions', 'Permissions'],
  ['projects', 'Projects'],
  ['storage', 'Storage'],
  ['about', 'About'],
] as const;

function Row({ title, desc, children }: { title: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-line py-4 last:border-0">
      <div className="min-w-0">
        <div className="text-[14px] font-medium">{title}</div>
        {desc && <div className="mt-0.5 text-[13px] leading-relaxed text-muted">{desc}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-bg p-0.5">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={cx('rounded-md px-3 py-1 text-[13px] transition-colors', value === v ? 'bg-raised text-fg shadow-sm' : 'text-muted hover:text-fg')}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function AccountSection() {
  const auth = useStore((s) => s.auth);
  const account = useStore((s) => s.account);
  const checking = useStore((s) => s.authChecking);
  const settings = useStore((s) => s.settings)!;
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState('');

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(null);
    }
  };

  const sub = settings.authMode === 'subscription';
  return (
    <div>
      <h3 className="mb-1 text-[16px] font-semibold">Account &amp; Authentication</h3>
      <p className="mb-4 text-[13px] leading-relaxed text-muted">
        Atelier runs the official Claude Code agent that ships with the Claude Agent SDK. It never asks for your password and never reads your tokens.
      </p>

      <Segmented
        value={settings.authMode}
        options={[
          ['subscription', 'Claude subscription'],
          ['apiKey', 'Anthropic API key'],
        ]}
        onChange={(v) => updateSettings({ authMode: v })}
      />

      <div className="mt-4 rounded-xl border border-line p-4">
        <div className="flex items-center gap-2">
          <span className={cx('h-2.5 w-2.5 rounded-full', checking ? 'bg-faint' : auth?.loggedIn ? 'bg-good' : 'bg-bad')} />
          <span className="text-[14px] font-medium">
            {checking ? 'Checking…' : auth?.loggedIn ? (sub ? 'Claude account connected' : 'API key configured') : sub ? 'No Claude account connected' : 'No API key stored'}
          </span>
          <button type="button" onClick={() => refreshAuth(true)} className="ml-auto rounded-md p-1 text-muted hover:bg-hover hover:text-fg" aria-label="Refresh status">
            <RefreshCw size={14} className={cx(checking && 'animate-spin')} />
          </button>
        </div>
        {auth?.loggedIn && (
          <dl className="mt-3 grid grid-cols-[130px_1fr] gap-y-1 text-[13px]">
            {(account?.email || auth.email) && (
              <>
                <dt className="text-muted">Email</dt>
                <dd>{String(account?.email ?? auth.email)}</dd>
              </>
            )}
            {sub && (account?.subscriptionType || auth.subscriptionType) && (
              <>
                <dt className="text-muted">Plan</dt>
                <dd className="capitalize">{String(account?.subscriptionType ?? auth.subscriptionType)}</dd>
              </>
            )}
            {account?.organization != null && (
              <>
                <dt className="text-muted">Organization</dt>
                <dd>{String(account.organization)}</dd>
              </>
            )}
            <dt className="text-muted">Method</dt>
            <dd>{sub ? 'Claude.ai sign-in, stored by Claude Code' : 'Your Console API key, encrypted by the operating system (DPAPI on Windows)'}</dd>
            {auth.loginExpiresAt && (
              <>
                <dt className="text-muted">Sign-in ends</dt>
                <dd>{new Date(auth.loginExpiresAt).toLocaleString()}</dd>
              </>
            )}
            {auth.cliVersion && (
              <>
                <dt className="text-muted">Claude Code</dt>
                <dd>{auth.cliVersion}</dd>
              </>
            )}
          </dl>
        )}
        {auth?.error && <p className="mt-2 text-[13px] text-bad">{auth.error}</p>}
      </div>

      {sub ? (
        <div className="mt-4 space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">
            <b className="text-fg">Connect</b> opens Claude Code's own sign-in in a console window. You sign in on Anthropic's website in your browser; if the browser shows a code, paste it into that window.
            Usage counts against your Claude plan's limits. This is meant for your own, personal use of the app.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={!!busy}
              onClick={() =>
                run('login', async () => {
                  const r = await api.auth.login('claudeai');
                  if (!r.started && r.message) toast(r.message);
                  await refreshAuth(true);
                })
              }
            >
              {busy === 'login' && <Loader2 size={14} className="animate-spin" />}
              {busy === 'login' ? 'Waiting for the sign-in window…' : auth?.loggedIn ? 'Re-authenticate' : 'Connect Claude account'}
            </Button>
            {auth?.loggedIn && (
              <Button variant="danger" disabled={!!busy} onClick={() => run('logout', async () => (await api.auth.logout(), await refreshAuth(true)))}>
                Disconnect
              </Button>
            )}
            <Button variant="ghost" onClick={() => api.auth.openTerminal()} title="For accepting updated terms or using Claude Code directly">
              Open Claude Code in a terminal
            </Button>
          </div>
          <p className="text-[12px] text-faint">Disconnect signs Claude Code out on this computer (the same as running “claude auth logout”).</p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <p className="text-[13px] leading-relaxed text-muted">
            Uses an API key from the Anthropic Console. Usage is billed to that Console account, not to a Claude subscription. The key is stored encrypted and only passed to the local Claude Code process.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={auth?.hasStoredApiKey ? '•••••••••• (stored)' : 'sk-ant-…'}
              autoComplete="off"
              spellCheck={false}
              className="h-9 flex-1 rounded-lg border border-line-strong bg-panel px-3 font-mono text-[13px] outline-none focus-visible:outline-none focus:border-fg/40"
            />
            <Button variant="primary" disabled={!key.trim() || !!busy} onClick={() => run('key', async () => (await api.auth.setApiKey(key), setKey(''), await refreshAuth(true)))}>
              Save
            </Button>
          </div>
          {auth?.hasStoredApiKey && (
            <div>
              <Button variant="danger" onClick={() => run('clear', async () => (await api.auth.clearApiKey(), await refreshAuth(true)))}>
                Remove stored key
              </Button>
            </div>
          )}
          <button type="button" className="inline-flex items-center gap-1 text-[13px] text-accent" onClick={() => api.openExternal('https://platform.claude.com/settings/keys')}>
            Get a key in the Claude Console <ExternalLink size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

function ProjectsSection() {
  const projects = useStore((s) => s.projects);
  const [sel, setSel] = useState<Project | null>(null);
  const [md, setMd] = useState<string>('');
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!sel) return;
    setLoaded(false);
    void api.projects.getClaudeMd(sel.id).then((v) => {
      setMd(v ?? '');
      setLoaded(true);
    });
  }, [sel]);
  return (
    <div>
      <h3 className="mb-1 text-[16px] font-semibold">Projects</h3>
      <p className="mb-4 text-[13px] text-muted">Removing a project here only removes it from Atelier. Files on disk are not touched.</p>
      <div className="space-y-1">
        {projects.length === 0 && <p className="text-[13px] text-muted">No projects yet.</p>}
        {projects.map((p) => (
          <div key={p.id} className={cx('flex items-center gap-2 rounded-lg px-2 py-2', sel?.id === p.id ? 'bg-hover' : 'hover:bg-hover')}>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSel(p)}>
              <div className="truncate text-[13.5px]">{p.name}</div>
              <div className="truncate font-mono text-[11.5px] text-faint">{p.path}</div>
            </button>
            <button type="button" aria-label="Show in Explorer" className="rounded-md p-1.5 text-muted hover:text-fg" onClick={() => api.projects.reveal(p.id)}>
              <FolderOpen size={15} />
            </button>
            <button
              type="button"
              aria-label="Remove from Atelier"
              className="rounded-md p-1.5 text-muted hover:text-bad"
              onClick={async () => {
                if (!confirm(`Remove “${p.name}” from Atelier? Its chats stay in your history; files on disk are not touched.`)) return;
                await api.projects.remove(p.id);
                if (sel?.id === p.id) setSel(null);
                await refreshProjects();
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>
      {sel && (
        <div className="mt-5">
          <div className="mb-1 text-[14px] font-medium">CLAUDE.md for {sel.name}</div>
          <p className="mb-2 text-[13px] text-muted">Project instructions Claude Code reads at the start of every coding chat in this folder.</p>
          <textarea
            value={md}
            disabled={!loaded}
            onChange={(e) => setMd(e.target.value)}
            rows={10}
            placeholder="# Project notes&#10;- How to build and test&#10;- Code style rules"
            className="scroll-thin w-full rounded-lg border border-line-strong bg-panel p-3 font-mono text-[12.5px] outline-none focus:border-fg/40"
          />
          <div className="mt-2 flex justify-end">
            <Button
              variant="primary"
              onClick={async () => {
                await api.projects.setClaudeMd(sel.id, md);
                toast('CLAUDE.md saved');
              }}
            >
              Save CLAUDE.md
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const POLICY_OPTS: [Policy, string][] = [
  ['allow', 'Allow'],
  ['ask', 'Ask'],
  ['deny', 'Block'],
];

export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const section = useStore((s) => s.settingsSection);
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.models);
  const modelsError = useStore((s) => s.modelsError);
  const auth = useStore((s) => s.auth);
  const { modelOptions, effortOptions, effortSupported } = useModelControls();
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    if (open && !info) void api.appInfo().then(setInfo);
  }, [open, info]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setState({ settingsOpen: false });
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open || !settings) return null;
  const pol = settings.policies;
  const setPol = (k: keyof typeof pol, v: Policy) => updateSettings({ policies: { ...pol, [k]: v } });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && setState({ settingsOpen: false })}>
      <div role="dialog" aria-label="Settings" className="fade-in flex h-[min(640px,90vh)] w-[min(880px,95vw)] overflow-hidden rounded-2xl border border-line bg-panel shadow-[0_20px_60px_rgba(0,0,0,0.25)]">
        <nav className="w-[200px] shrink-0 border-r border-line bg-sidebar p-3">
          <div className="mb-3 px-2 text-[15px] font-semibold">Settings</div>
          {SECTIONS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setState({ settingsSection: id })}
              className={cx('block w-full rounded-lg px-2.5 py-1.5 text-left text-[13.5px]', section === id ? 'bg-hover text-fg' : 'text-muted hover:bg-hover hover:text-fg')}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="relative min-w-0 flex-1">
          <button type="button" aria-label="Close settings" onClick={() => setState({ settingsOpen: false })} className="absolute right-3 top-3 z-10 rounded-lg p-1.5 text-muted hover:bg-hover hover:text-fg">
            <X size={18} />
          </button>
          <div className="scroll-thin h-full overflow-y-auto px-8 py-6">
            {section === 'general' && (
              <div>
                <h3 className="mb-2 text-[16px] font-semibold">General</h3>
                <Row title="Send with Enter" desc="When off, use Ctrl+Enter to send and Enter for a new line.">
                  <Toggle label="Send with Enter" checked={settings.sendWithEnter} onChange={(v) => updateSettings({ sendWithEnter: v })} />
                </Row>
                <Row title="Default mode for coding chats" desc="You can also switch this in the message box.">
                  <Dropdown
                    label="Permission mode"
                    align="right"
                    value={settings.permissionMode}
                    options={[
                      { value: 'default', label: 'Ask before changes' },
                      { value: 'acceptEdits', label: 'Auto-accept edits' },
                      { value: 'plan', label: 'Plan only' },
                    ]}
                    onChange={(v) => updateSettings({ permissionMode: v })}
                  />
                </Row>
                <Row title="Keyboard shortcuts" desc="Ctrl+N new chat · Ctrl+K search · Ctrl+, settings · Ctrl+B sidebar · Esc stop / deny · Enter allow" >
                  <span />
                </Row>
              </div>
            )}
            {section === 'appearance' && (
              <div>
                <h3 className="mb-2 text-[16px] font-semibold">Appearance</h3>
                <Row title="Theme">
                  <Segmented
                    value={settings.theme}
                    options={[
                      ['system', 'System'],
                      ['light', 'Light'],
                      ['dark', 'Dark'],
                    ]}
                    onChange={(v) => updateSettings({ theme: v })}
                  />
                </Row>
              </div>
            )}
            {section === 'account' && <AccountSection />}
            {section === 'models' && (
              <div>
                <h3 className="mb-1 text-[16px] font-semibold">Models</h3>
                <p className="mb-3 text-[13px] text-muted">This list comes from Claude Code for your account, so it only shows models you can actually use.</p>
                {!auth?.loggedIn && <p className="text-[13px] text-bad">Connect an account to load the models.</p>}
                {modelsError && <p className="mb-2 text-[13px] text-bad">{modelsError}</p>}
                <Row title="Model for new messages">
                  <Dropdown label="Model" align="right" value={settings.model ?? ''} options={modelOptions} onChange={(v) => updateSettings({ model: v || null })} />
                </Row>
                <div className="mt-2 space-y-2">
                  {models.map((m) => (
                    <div key={m.value} className="rounded-lg border border-line px-3 py-2">
                      <div className="text-[13.5px] font-medium">
                        {m.displayName} <span className="font-mono text-[11.5px] text-faint">{m.value}</span>
                      </div>
                      <div className="text-[12.5px] text-muted">{m.description}</div>
                    </div>
                  ))}
                </div>
                <Button className="mt-3" variant="ghost" onClick={() => refreshAuth(true)}>
                  <RefreshCw size={14} /> Reload list
                </Button>
              </div>
            )}
            {section === 'effort' && (
              <div>
                <h3 className="mb-1 text-[16px] font-semibold">Thinking effort</h3>
                <p className="mb-3 text-[13px] text-muted">Higher effort lets Claude think longer before answering. It is slower and uses more of your limits. Only levels your selected model supports are offered.</p>
                {effortSupported ? (
                  <Row title="Effort for new messages">
                    <Dropdown label="Effort" align="right" value={settings.effort} options={effortOptions} onChange={(v) => updateSettings({ effort: v })} />
                  </Row>
                ) : (
                  <p className="text-[13px] text-muted">The selected model does not report adjustable effort levels.</p>
                )}
              </div>
            )}
            {section === 'permissions' && (
              <div>
                <h3 className="mb-1 text-[16px] font-semibold">Permissions</h3>
                <p className="mb-3 text-[13px] leading-relaxed text-muted">
                  These rules are applied through Claude Code's own permission system. Reading files inside the open project is always allowed. Claude Code's built-in safety checks and your own
                  settings files still apply on top. Atelier never turns permission checks off.
                </p>
                <Row title="Editing files" desc="Creating, changing and overwriting files">
                  <Segmented value={pol.fileEdits} options={POLICY_OPTS} onChange={(v) => setPol('fileEdits', v)} />
                </Row>
                <Row title="Terminal commands" desc="Builds, tests, installs, git — and also deleting or moving files via the shell">
                  <Segmented value={pol.terminal} options={POLICY_OPTS} onChange={(v) => setPol('terminal', v)} />
                </Row>
                <Row title="Web access" desc="Fetching pages and searching the web">
                  <Segmented value={pol.network} options={POLICY_OPTS} onChange={(v) => setPol('network', v)} />
                </Row>
                <Row title="Everything else" desc="Reading outside the project, MCP tools, approving plans">
                  <Segmented value={pol.other} options={POLICY_OPTS} onChange={(v) => setPol('other', v)} />
                </Row>
                {pol.terminal === 'allow' && (
                  <p className="mt-2 rounded-lg border border-[color-mix(in_srgb,var(--bad)_30%,transparent)] px-3 py-2 text-[13px] text-bad">
                    “Allow” for terminal commands lets Claude run any command, including ones that delete files, without asking.
                  </p>
                )}
              </div>
            )}
            {section === 'projects' && <ProjectsSection />}
            {section === 'storage' && (
              <div>
                <h3 className="mb-2 text-[16px] font-semibold">Storage</h3>
                <Row title="App data" desc={<span className="break-all font-mono text-[12px]">{info?.userData}</span>}>
                  <span />
                </Row>
                <p className="text-[13px] leading-relaxed text-muted">
                  Chats, projects and settings are stored locally in <span className="font-mono">atelier.sqlite</span>. Attached files are copied to <span className="font-mono">attachments</span>. The full
                  agent transcripts (used to continue sessions) are kept by Claude Code in <span className="font-mono">%USERPROFILE%\.claude\projects</span>. No credentials are stored in the chat
                  database.
                </p>
              </div>
            )}
            {section === 'about' && (
              <div>
                <h3 className="mb-2 text-[16px] font-semibold">About Atelier</h3>
                <Row title="Version">
                  <span className="text-[13px]">{info?.version}</span>
                </Row>
                <Row title="Claude Agent SDK">
                  <span className="text-[13px]">{info?.sdkVersion}</span>
                </Row>
                <Row title="Claude Code">
                  <span className="text-[13px]">{auth?.cliVersion ?? '—'}</span>
                </Row>
                <p className="mt-3 text-[13px] leading-relaxed text-muted">
                  Atelier is an independent app powered by Claude through the Claude Agent SDK. It is not made or endorsed by Anthropic.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
