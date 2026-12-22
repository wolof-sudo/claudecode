import {
  Activity,
  Blocks,
  Bot,
  Cpu,
  Plug,
  Sparkles,
  SquareSlash,
  Webhook,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Info,
  Keyboard,
  Palette,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserRound,
  X,
  FolderGit2,
  type LucideIcon, Import } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AppInfo, Policy, Project, Theme } from '../../shared/types';
import { api } from '../api';
import { askConfirm, errMsg, refreshAuth, refreshProjects, setState, toast, updateSettings, revealProject, useStore, importClaudeAi, scanHistory } from '../store';
import { effortFor } from '../lib/composer';
import { useModelControls } from './Header';
import { Mascot } from './mascot/Mascot';
import { MascotEmpty } from './mascot/MascotParts';
import { Button, Dialog, Dropdown, IconButton, Kbd, Segmented, Spinner, StatusDot, Toggle, cx } from './ui';
import { EXTENSION_TITLES, ExtensionSection, isExtensionSection, type ExtensionSectionId } from './extensions/ExtensionSection';
import { TrustPanel } from './extensions/TrustPanel';

type SectionId = 'general' | 'appearance' | 'shortcuts' | 'account' | 'models' | 'permissions' | 'projects' | 'import' | 'storage' | 'about' | ExtensionSectionId;

const GROUPS: { label: string; items: [SectionId, string, LucideIcon][] }[] = [
  {
    label: 'App',
    items: [
      ['general', 'General', SlidersHorizontal],
      ['appearance', 'Appearance', Palette],
      ['shortcuts', 'Keyboard shortcuts', Keyboard],
    ],
  },
  {
    label: 'Claude',
    items: [
      ['account', 'Account', UserRound],
      ['models', 'Models', Cpu],
      ['permissions', 'Permissions', ShieldCheck],
    ],
  },
  {
    label: 'Claude Code',
    items: [
      ['plugins', 'Plugins', Blocks],
      ['mcp', 'MCP servers', Plug],
      ['skills', 'Skills', Sparkles],
      ['agents', 'Agents', Bot],
      ['commands', 'Slash commands', SquareSlash],
      ['hooks', 'Hooks', Webhook],
    ],
  },
  {
    label: 'Workspace',
    items: [
      ['projects', 'Projects', FolderGit2],
      ['import', 'Import chats', Import],
      ['diagnostics', 'Diagnostics', Activity],
      ['storage', 'Storage', HardDrive],
      ['about', 'About', Info],
    ],
  },
];

const TITLES: Record<SectionId, [string, string?]> = {
  general: ['General', 'How messages are sent, how coding chats start and when Atelier speaks up.'],
  appearance: ['Appearance', 'Atelier follows your Windows theme unless you pick one here.'],
  shortcuts: ['Keyboard shortcuts', 'Everything you can do without the mouse.'],
  account: ['Account & Authentication', 'Atelier runs the official Claude Code agent that ships with the Claude Agent SDK. It never asks for your password and never reads your tokens.'],
  models: ['Models', 'This list comes from Claude Code for your account, so it only shows models you can use.'],
  permissions: [
    'Permissions',
    'Rules applied through Claude Code’s own permission system. Reading files inside the open project is always allowed, and Claude Code’s built-in safety checks still apply. Atelier never turns permission checks off.',
  ],
  projects: ['Projects', 'Removing a project only removes it from Atelier. Files on disk are not touched.'],
  import: ['Import chats', 'Chats you already had with Claude outside Atelier.'],
  storage: ['Storage', 'Everything Atelier keeps lives on this computer.'],
  about: ['About Atelier'],
  ...EXTENSION_TITLES,
};

/* ------------------------------------------------------------ layout bits */
function Group({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cx('mt-6 first:mt-0', className)}>
      {title && <h4 className="mb-2 text-xs font-medium text-muted">{title}</h4>}
      <div className="rounded-lg shadow-[0_0_0_1px_var(--line-strong)]">{children}</div>
    </section>
  );
}

function Row({ title, desc, children, htmlFor }: { title: string; desc?: React.ReactNode; children?: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="flex min-h-14 items-center justify-between gap-6 border-b border-line px-4 py-3 last:border-0">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="block text-sm font-medium text-fg">
          {title}
        </label>
        {desc && <div className="mt-0.5 text-xs leading-relaxed text-muted">{desc}</div>}
      </div>
      {children && <div className="shrink-0">{children}</div>}
    </div>
  );
}

function Note({ tone = 'muted', children }: { tone?: 'muted' | 'bad'; children: React.ReactNode }) {
  return (
    <p className={cx('mt-3 rounded-md px-3 py-2.5 text-xs leading-relaxed', tone === 'bad' ? 'bg-bad-soft text-bad' : 'bg-hover text-muted')}>{children}</p>
  );
}

/* ---------------------------------------------------------------- account */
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
  const facts: [string, React.ReactNode][] = [];
  if (auth?.loggedIn) {
    if (account?.email || auth.email) facts.push(['Email', String(account?.email ?? auth.email)]);
    if (sub && (account?.subscriptionType || auth.subscriptionType))
      facts.push(['Plan', <span className="capitalize">{String(account?.subscriptionType ?? auth.subscriptionType)}</span>]);
    if (account?.organization != null) facts.push(['Organization', String(account.organization)]);
    facts.push(['Method', sub ? 'Claude.ai sign-in, stored by Claude Code' : 'Console API key, encrypted by Windows (DPAPI)']);
    if (auth.loginExpiresAt) facts.push(['Sign-in ends', new Date(auth.loginExpiresAt).toLocaleString()]);
    if (auth.cliVersion) facts.push(['Claude Code', auth.cliVersion]);
  }

  return (
    <div>
      <Segmented
        label="Sign-in method"
        value={settings.authMode}
        options={[
          ['subscription', 'Claude subscription'],
          ['apiKey', 'Anthropic API key'],
        ]}
        onChange={(v) => updateSettings({ authMode: v })}
      />

      <div className="mt-4 rounded-lg shadow-[0_0_0_1px_var(--line-strong)]">
        <div className="flex items-center gap-2.5 px-4 py-3.5">
          <StatusDot tone={checking ? 'idle' : auth?.loggedIn ? 'good' : 'bad'} pulse={checking} />
          <span className="text-sm font-medium">
            {checking ? 'Checking…' : auth?.loggedIn ? (sub ? 'Claude account connected' : 'API key configured') : sub ? 'No Claude account connected' : 'No API key stored'}
          </span>
          <IconButton label="Check again" size="sm" className="ml-auto" onClick={() => refreshAuth(true)} disabled={checking}>
            <RefreshCw size={14} className={cx(checking && 'animate-spin')} />
          </IconButton>
        </div>
        {facts.length > 0 && (
          <dl className="grid grid-cols-[120px_1fr] gap-x-4 gap-y-1.5 border-t border-line px-4 py-3.5 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="min-w-0 break-words">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {auth?.error && <p className="border-t border-line px-4 py-3 text-sm text-bad">{auth.error}</p>}
      </div>

      {sub ? (
        <div className="mt-5">
          <p className="text-sm leading-relaxed text-muted">
            <span className="font-medium text-fg">Connect</span> opens Claude Code’s own sign-in in a console window. You sign in on Anthropic’s website in your browser; if it shows a
            code, paste it into that window. Usage counts against your Claude plan’s limits. This is meant for your own, personal use of the app.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant="primary"
              loading={busy === 'login'}
              disabled={!!busy}
              onClick={() =>
                run('login', async () => {
                  const r = await api.auth.login('claudeai');
                  if (!r.started && r.message) toast(r.message);
                  await refreshAuth(true);
                })
              }
            >
              {busy === 'login' ? 'Waiting for the sign-in window…' : auth?.loggedIn ? 'Re-authenticate' : 'Connect Claude account'}
            </Button>
            {auth?.loggedIn && (
              <Button variant="danger" loading={busy === 'logout'} disabled={!!busy} onClick={() => run('logout', async () => (await api.auth.logout(), await refreshAuth(true)))}>
                Disconnect
              </Button>
            )}
            <Button variant="ghost" onClick={() => api.auth.openTerminal()} tip="For accepting updated terms or using Claude Code directly">
              Open Claude Code in a terminal
            </Button>
          </div>
          <p className="mt-3 text-xs text-faint">Disconnect signs Claude Code out on this computer, the same as running “claude auth logout”.</p>
        </div>
      ) : (
        <div className="mt-5">
          <p className="text-sm leading-relaxed text-muted">
            Uses an API key from the Anthropic Console. Usage is billed to that Console account, not to a Claude subscription. The key is stored encrypted and never
            leaves Atelier: Claude Code and the commands it runs only see a temporary token.
          </p>
          <form
            className="mt-4 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim() && !busy) void run('key', async () => (await api.auth.setApiKey(key), setKey(''), await refreshAuth(true)));
            }}
          >
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={auth?.hasStoredApiKey ? '•••••••••• (stored)' : 'sk-ant-…'}
              aria-label="Anthropic API key"
              autoComplete="off"
              spellCheck={false}
              className="h-8 min-w-0 flex-1 rounded-md bg-raised px-3 font-mono text-xs shadow-[0_0_0_1px_var(--line-strong)] outline-none transition-shadow focus-visible:outline-none focus:shadow-[0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)]"
            />
            <Button type="submit" variant="primary" loading={busy === 'key'} disabled={!key.trim() || !!busy}>
              Save
            </Button>
          </form>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {auth?.hasStoredApiKey && (
              <Button variant="danger" size="sm" loading={busy === 'clear'} onClick={() => run('clear', async () => (await api.auth.clearApiKey(), await refreshAuth(true)))}>
                Remove stored key
              </Button>
            )}
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1.5 rounded-sm px-1 text-xs font-medium text-accent-ink hover:underline"
              onClick={() => api.openExternal('https://platform.claude.com/settings/keys')}
            >
              Get a key in the Claude Console <ExternalLink size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* --------------------------------------------------------------- projects */
function ProjectsSection() {
  const projects = useStore((s) => s.projects);
  const [sel, setSel] = useState<Project | null>(null);
  const [md, setMd] = useState<string>('');
  const [saved, setSaved] = useState<string>('');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!sel) return;
    setLoaded(false);
    void api.projects.getClaudeMd(sel.id).then((v) => {
      setMd(v ?? '');
      setSaved(v ?? '');
      setLoaded(true);
    });
  }, [sel]);
  return (
    <div>
      {projects.length === 0 ? (
        <div className="rounded-lg shadow-[0_0_0_1px_var(--line-strong)]">
          <MascotEmpty state="curious" title="No projects yet.">
            Open a folder from the sidebar to start coding with Claude.
          </MascotEmpty>
        </div>
      ) : (
        <div className="rounded-lg shadow-[0_0_0_1px_var(--line-strong)]">
          {projects.map((p) => (
            <div key={p.id} className={cx('group flex items-center gap-2 border-b border-line px-2 py-1.5 last:border-0', sel?.id === p.id && 'bg-selected')}>
              <button type="button" className="min-w-0 flex-1 rounded-md px-2 py-1 text-left" onClick={() => setSel(p)} aria-pressed={sel?.id === p.id}>
                <div className="truncate text-sm font-medium">{p.name}</div>
                <div className="truncate font-mono text-2xs text-faint">{p.path}</div>
              </button>
              <IconButton label="Show in Explorer" size="sm" onClick={() => void revealProject(p.id)}>
                <FolderOpen size={14} />
              </IconButton>
              <IconButton
                label="Remove from Atelier"
                size="sm"
                className="hover:text-bad"
                onClick={async () => {
                  const ok = await askConfirm({
                    title: `Remove ${p.name} from Atelier?`,
                    body: 'Its chats stay in your history. Files on disk are not touched.',
                    confirmLabel: 'Remove project',
                    danger: true,
                  });
                  if (!ok) return;
                  await api.projects.remove(p.id);
                  if (sel?.id === p.id) setSel(null);
                  await refreshProjects();
                }}
              >
                <Trash2 size={14} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {projects.length > 0 && !sel && <p className="mt-3 text-xs text-faint">Select a project to edit its CLAUDE.md.</p>}
      {sel && <TrustPanel project={sel} />}
      {sel && (
        <div className="enter mt-6">
          <div className="flex items-baseline justify-between gap-3">
            <h4 className="text-sm font-medium">CLAUDE.md for {sel.name}</h4>
            {loaded && md !== saved && <span className="text-xs text-warn">Unsaved changes</span>}
          </div>
          <p className="mb-2 mt-0.5 text-xs text-muted">Project instructions Claude Code reads at the start of every coding chat in this folder.</p>
          <textarea
            value={md}
            disabled={!loaded}
            aria-label={`CLAUDE.md for ${sel.name}`}
            onChange={(e) => setMd(e.target.value)}
            rows={11}
            placeholder={'# Project notes\n- How to build and test\n- Code style rules'}
            className="scroll-thin w-full rounded-md bg-code p-3 font-mono text-xs leading-[1.6] shadow-[0_0_0_1px_var(--line-strong)] outline-none transition-shadow focus-visible:outline-none focus:shadow-[0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)] disabled:opacity-60"
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button variant="ghost" disabled={md === saved} onClick={() => setMd(saved)}>
              Revert
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!loaded || md === saved}
              onClick={async () => {
                setSaving(true);
                try {
                  await api.projects.setClaudeMd(sel.id, md);
                  setSaved(md);
                  toast('CLAUDE.md saved');
                } catch (e) {
                  toast(errMsg(e));
                } finally {
                  setSaving(false);
                }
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

/* ---------------------------------------------------------------- import */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function ImportSection() {
  const local = useStore((s) => s.localChats);
  const [busy, setBusy] = useState<'scan' | 'export' | null>(null);
  const [result, setResult] = useState<string | null>(null);
  return (
    <div>
      <Group title="Claude Code on this computer">
        <Row
          title={local?.error ? 'Could not read the chats' : local ? `${plural(local.total, 'chat')} in Atelier` : 'Looking for chats…'}
          desc={local?.error ?? 'Chats from the terminal, VS Code and the Code tab of the Claude app appear in Atelier by themselves, in the project they belong to, and can be continued.'}
        >
          <Button
            loading={busy === 'scan'}
            onClick={async () => {
              setBusy('scan');
              const r = await scanHistory();
              setBusy(null);
              if (r) toast(r.added ? `${plural(r.added, 'new chat')} found` : 'No new chats found');
            }}
          >
            Look again
          </Button>
        </Row>
      </Group>
      <Group title="claude.ai and the Claude app">
        <Row title="1. Request your data" desc="On claude.ai, open Settings → Privacy and choose “Export data”. This works in the browser and the desktop app, not on a phone. You get an e-mail with a download link that is valid for 24 hours.">
          <Button onClick={() => void api.openExternal('https://claude.ai/settings/data-privacy-controls')}>Open claude.ai</Button>
        </Row>
        <Row title="2. Import the file" desc="Choose the ZIP file from that e-mail. If there are several, select them all together.">
          <Button
            variant="primary"
            loading={busy === 'export'}
            onClick={async () => {
              setBusy('export');
              setResult(null);
              const r = await importClaudeAi();
              setBusy(null);
              if (!r) return;
              const parts = [`${plural(r.added, 'chat')} and ${plural(r.projects, 'project')} imported.`];
              if (r.updated.length) parts.push(`${plural(r.updated.length, 'chat')} updated.`);
              if (r.unchanged) parts.push(`${r.unchanged} already here.`);
              if (r.empty) parts.push(`${r.empty} without messages left out.`);
              setResult(parts.join(' '));
            }}
          >
            Choose file…
          </Button>
        </Row>
      </Group>
      {result && (
        <p role="status" className="mt-3 text-sm text-fg">
          {result}
        </p>
      )}
      <Note>
        The export is a copy: new claude.ai chats only appear after another export, and nothing you write here goes back to claude.ai. Files you had attached there are not part of it. When you continue an imported chat, Claude gets its earlier messages (in very long chats, the newest part).
      </Note>
    </div>
  );
}

/* ------------------------------------------------------------- appearance */
function ThemeTile({ value, current, label, onPick }: { value: Theme; current: Theme; label: string; onPick: (t: Theme) => void }) {
  const swatch = (dark: boolean) => (
    <span className={cx('flex h-full w-full overflow-hidden', dark ? 'bg-[#1a1c1d]' : 'bg-[#f8f9f8]')}>
      <span className={cx('h-full w-[30%]', dark ? 'bg-[#141617]' : 'bg-[#edf0ef]')} />
      <span className="flex flex-1 flex-col justify-end gap-1 p-2">
        <span className={cx('ml-auto h-1.5 w-[45%] rounded-full', dark ? 'bg-white/15' : 'bg-black/10')} />
        <span className={cx('h-1.5 w-[80%] rounded-full', dark ? 'bg-white/10' : 'bg-black/[.07]')} />
        <span className={cx('mt-1 h-3 rounded-[3px]', dark ? 'bg-[#222526] shadow-[0_0_0_1px_rgba(255,255,255,0.1)]' : 'bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.1)]')} />
      </span>
    </span>
  );
  const selected = value === current;
  return (
    <button type="button" role="radio" aria-checked={selected} onClick={() => onPick(value)} className="group flex flex-col items-start gap-2 text-left">
      <span
        className={cx(
          'block h-[84px] w-full overflow-hidden rounded-md transition-shadow duration-150',
          selected ? 'shadow-[0_0_0_2px_var(--accent)]' : 'shadow-[0_0_0_1px_var(--line-strong)] group-hover:shadow-[0_0_0_1px_color-mix(in_srgb,var(--fg)_30%,transparent)]',
        )}
      >
        {value === 'system' ? (
          <span className="relative block h-full w-full">
            <span className="absolute inset-0">{swatch(false)}</span>
            <span className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">{swatch(true)}</span>
          </span>
        ) : (
          swatch(value === 'dark')
        )}
      </span>
      <span className={cx('text-sm', selected ? 'font-medium text-fg' : 'text-muted')}>{label}</span>
    </button>
  );
}

/* --------------------------------------------------------------- shortcuts */
const SHORTCUTS: [string, string[][]][] = [
  ['New chat', [['Ctrl', 'N']]],
  ['Search chats, projects and commands', [['Ctrl', 'K'], ['Ctrl', 'Shift', 'P']]],
  ['Show or hide the sidebar', [['Ctrl', 'B']]],
  ['Open settings', [['Ctrl', ',']]],
  ['Run a command, skill or plugin command', [['/']]],
  ['Mention a project file', [['@']]],
  ['Stop Claude', [['Esc']]],
  ['Allow a permission request', [['Enter']]],
  ['Deny a permission request', [['Esc']]],
  ['Send an edited message', [['Ctrl', 'Enter']]],
  ['Chat and project actions', [['Right-click']]],
];

/* ------------------------------------------------------------------ modal */
const POLICY_OPTS: [Policy, string][] = [
  ['allow', 'Allow'],
  ['ask', 'Ask'],
  ['deny', 'Block'],
];

export function SettingsModal() {
  const open = useStore((s) => s.settingsOpen);
  const sectionRaw = useStore((s) => s.settingsSection);
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.models);
  const modelsError = useStore((s) => s.modelsError);
  const auth = useStore((s) => s.auth);
  const authChecking = useStore((s) => s.authChecking);
  const { modelOptions, effortOptions, effortSupported } = useModelControls();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const section = (sectionRaw === 'effort' ? 'models' : sectionRaw) as SectionId;

  useEffect(() => {
    if (open && !info) void api.appInfo().then(setInfo);
  }, [open, info]);

  if (!settings) return null;
  const pol = settings.policies;
  const setPol = (k: keyof typeof pol, v: Policy) => updateSettings({ policies: { ...pol, [k]: v } });
  const close = () => setState({ settingsOpen: false });
  const [title, desc] = TITLES[section] ?? TITLES.general;

  return (
    <Dialog open={open} onClose={close} label="Settings" initialFocus="nav [aria-current=page]" className="flex h-[min(680px,90vh)] w-[min(920px,94vw)] overflow-hidden rounded-xl">
      <nav aria-label="Settings sections" className="flex w-[212px] shrink-0 flex-col border-r border-line bg-chrome px-2 pb-3 pt-4 max-[820px]:w-[176px]">
        <div className="mb-2 px-2.5 font-display text-base font-semibold tracking-[-0.01em]">Settings</div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          {GROUPS.map((g) => (
            <div key={g.label} className="mt-4 first:mt-1">
              <div className="mb-1 px-2.5 text-2xs font-medium text-faint">{g.label}</div>
              {g.items.map(([id, label, Icon]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setState({ settingsSection: id })}
                  aria-current={section === id ? 'page' : undefined}
                  className={cx(
                    'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm transition-colors duration-100',
                    section === id ? 'bg-selected font-medium text-fg' : 'text-muted hover:bg-hover hover:text-fg',
                  )}
                >
                  <Icon size={15} className={cx('shrink-0', section === id ? 'text-accent' : '')} />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <div className="relative flex min-w-0 flex-1 flex-col">
        <IconButton label="Close settings" className="absolute right-3 top-3 z-10" onClick={close} tip="Close (Esc)">
          <X size={16} />
        </IconButton>
        <div key={section} className="scroll-thin fade-in min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-7 max-[820px]:px-6">
          <header className="mb-6 max-w-[600px] pr-10">
            <h3 className="font-display text-xl font-semibold tracking-[-0.015em]">{title}</h3>
            {desc && <p className="mt-1.5 text-sm leading-relaxed text-muted">{desc}</p>}
          </header>
          <div className="max-w-[640px]">
            {section === 'general' && (
              <Group>
                <Row title="Send with Enter" desc="When off, Ctrl+Enter sends and Enter starts a new line.">
                  <Toggle label="Send with Enter" checked={settings.sendWithEnter} onChange={(v) => updateSettings({ sendWithEnter: v })} />
                </Row>
                <Row title="Default mode for coding chats" desc="For new chats. The message box changes it for one chat only.">
                  <Dropdown
                    label="Permission mode"
                    align="right"
                    variant="field"
                    value={settings.permissionMode}
                    options={[
                      { value: 'default', label: 'Ask before changes' },
                      { value: 'acceptEdits', label: 'Auto-accept edits' },
                      { value: 'plan', label: 'Plan only' },
                    ]}
                    onChange={(v) => updateSettings({ permissionMode: v })}
                  />
                </Row>
                <Row title="Desktop notifications" desc="When Claude finishes or needs your answer while Atelier is in the background.">
                  <Toggle label="Desktop notifications" checked={settings.notifications} onChange={(v) => updateSettings({ notifications: v })} />
                </Row>
              </Group>
            )}

            {section === 'appearance' && (
              <>
                <h4 className="mb-3 text-xs font-medium text-muted">Theme</h4>
                <div role="radiogroup" aria-label="Theme" className="grid max-w-[520px] grid-cols-3 gap-4">
                  <ThemeTile value="system" current={settings.theme} label="System" onPick={(t) => updateSettings({ theme: t })} />
                  <ThemeTile value="light" current={settings.theme} label="Light" onPick={(t) => updateSettings({ theme: t })} />
                  <ThemeTile value="dark" current={settings.theme} label="Dark" onPick={(t) => updateSettings({ theme: t })} />
                </div>
                <Note>Animations follow the Windows setting “Animation effects”. When it is off, Atelier swaps motion for short fades.</Note>
                <h4 className="mb-3 mt-8 text-xs font-medium text-muted">Mascot</h4>
                <div className="mascot-host flex max-w-[520px] items-center gap-4">
                  <Mascot state="default" size={44} idle={settings.mascotMotion !== 'off'} interactive tracking />
                  <div className="min-w-0 flex-1">
                    <Segmented
                      label="Mascot animations"
                      value={settings.mascotMotion ?? 'system'}
                      options={[
                        ['system', 'Follow Windows'],
                        ['full', 'Always'],
                        ['off', 'Off'],
                      ]}
                      onChange={(v) => updateSettings({ mascotMotion: v })}
                    />
                    <p className="mt-2 text-xs text-muted">“Always” keeps the mascot moving even when Windows animation effects are off. The rest of Atelier still follows Windows.</p>
                  </div>
                </div>
              </>
            )}

            {section === 'shortcuts' && (
              <Group>
                {SHORTCUTS.map(([label, combos]) => (
                  <div key={label} className="flex min-h-11 items-center justify-between gap-4 border-b border-line px-4 py-2 last:border-0">
                    <span className="text-sm">{label}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      {combos.map((keys, i) => (
                        <span key={i} className="flex items-center gap-1">
                          {i > 0 && <span className="mr-1 text-xs text-faint">or</span>}
                          {keys.map((k) => (
                            <Kbd key={k} className="h-[22px] min-w-[22px] px-1.5 text-xs">
                              {k}
                            </Kbd>
                          ))}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
                <div className="border-t border-line px-4 py-3 text-xs text-muted">
                  {settings.sendWithEnter ? 'Enter sends a message, Shift+Enter starts a new line.' : 'Ctrl+Enter sends a message, Enter starts a new line.'}
                </div>
              </Group>
            )}

            {section === 'account' && <AccountSection />}

            {section === 'models' && (
              <>
                {!auth?.loggedIn && <Note tone="bad">Connect an account to load the models.</Note>}
                {modelsError && <Note tone="bad">{modelsError}</Note>}
                <Group className={cx(!auth?.loggedIn || modelsError ? 'mt-4' : '')}>
                  <Row title="Model for new messages" desc="You can also switch it in the message box.">
                    <Dropdown label="Model" align="right" variant="field" value={settings.model ?? ''} options={modelOptions} onChange={(v) => updateSettings({ model: v || null })} />
                  </Row>
                  <Row
                    title="Thinking effort"
                    desc={
                      effortSupported
                        ? 'Higher effort lets Claude think longer before answering. It is slower and uses more of your limits.'
                        : 'The selected model does not report adjustable effort levels.'
                    }
                  >
                    {effortSupported && <Dropdown label="Effort" align="right" variant="field" value={effortFor(models, settings.model, settings.effort)} options={effortOptions} onChange={(v) => updateSettings({ effort: v })} />}
                  </Row>
                </Group>
                {models.length > 0 && (
                  <Group title="Available to your account">
                    {models.map((m) => (
                      <div key={m.value} className="flex items-start gap-3 border-b border-line px-4 py-3 last:border-0">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-sm font-medium">{m.displayName}</span>
                            <span className="truncate font-mono text-2xs text-faint">{m.value}</span>
                          </div>
                          <div className="mt-0.5 text-xs text-muted">{m.description}</div>
                        </div>
                        {(settings.model ?? 'default') === m.value && <span className="shrink-0 rounded-xs bg-accent-soft px-1.5 py-0.5 text-2xs font-medium text-accent-ink">In use</span>}
                      </div>
                    ))}
                  </Group>
                )}
                <Button className="mt-3" variant="ghost" size="sm" onClick={() => refreshAuth(true)} disabled={authChecking}>
                  {authChecking ? <Spinner size={13} /> : <RefreshCw size={13} />} Reload list
                </Button>
              </>
            )}

            {section === 'permissions' && (
              <>
                <Group>
                  <Row title="Editing files" desc="Creating, changing and overwriting files">
                    <Segmented size="sm" label="Editing files" value={pol.fileEdits} options={POLICY_OPTS} onChange={(v) => setPol('fileEdits', v)} />
                  </Row>
                  <Row title="Terminal commands" desc="Builds, tests, installs, git, and also deleting or moving files through the shell">
                    <Segmented size="sm" label="Terminal commands" value={pol.terminal} options={POLICY_OPTS} onChange={(v) => setPol('terminal', v)} />
                  </Row>
                  <Row title="Web access" desc="Fetching pages and searching the web">
                    <Segmented size="sm" label="Web access" value={pol.network} options={POLICY_OPTS} onChange={(v) => setPol('network', v)} />
                  </Row>
                  <Row title="Everything else" desc="Reading outside the project and MCP tools. Plans and questions always ask.">
                    <Segmented size="sm" label="Everything else" value={pol.other} options={POLICY_OPTS} onChange={(v) => setPol('other', v)} />
                  </Row>
                </Group>
                {pol.terminal === 'allow' && (
                  <Note tone="bad">“Allow” for terminal commands lets Claude run any command, including ones that delete files, without asking.</Note>
                )}
              </>
            )}

            {section === 'projects' && <ProjectsSection />}
            {section === 'import' && <ImportSection />}
            {isExtensionSection(section) && <ExtensionSection id={section} />}

            {section === 'storage' && (
              <>
                <Group>
                  <Row title="App data" desc={<span className="break-all font-mono text-2xs">{info?.userData ?? '…'}</span>} />
                </Group>
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  Chats, projects and settings are stored in <span className="font-mono text-xs text-fg">atelier.sqlite</span>. Attached files are copied to{' '}
                  <span className="font-mono text-xs text-fg">attachments</span>. The full agent transcripts used to continue sessions are kept by Claude Code in{' '}
                  <span className="font-mono text-xs text-fg">%USERPROFILE%\.claude\projects</span>. No credentials are stored in the chat database.
                </p>
              </>
            )}

            {section === 'about' && (
              <>
                <div className="mb-6 flex items-center gap-3">
                  <Mascot size={44} interactive />
                  <div>
                    <div className="font-display text-lg font-semibold tracking-[-0.01em]">Atelier</div>
                    <div className="text-xs text-muted">Version {info?.version ?? '…'}</div>
                  </div>
                </div>
                <Group>
                  <Row title="Claude Agent SDK">
                    <span className="font-mono text-xs text-muted">{info?.sdkVersion ?? '…'}</span>
                  </Row>
                  <Row title="Claude Code">
                    <span className="font-mono text-xs text-muted">{auth?.cliVersion ?? 'Not detected'}</span>
                  </Row>
                </Group>
                <p className="mt-4 text-sm leading-relaxed text-muted">
                  Atelier is an independent app powered by Claude through the Claude Agent SDK. It is not made or endorsed by Anthropic.
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
