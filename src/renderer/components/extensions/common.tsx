// Shared building blocks for the Claude Code extension sections in Settings.
// Visual language follows the redesign (Settings.tsx Group/Row, ui.tsx tokens).
import { Folder, Globe } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { errMsg, setState, toast, useStore } from '../../store';
import { Mascot, type MascotState } from '../mascot/Mascot';
import { Dropdown, StatusDot as UiStatusDot, cx } from '../ui';

/** "Everywhere" (user scope) or one project. Remembered across sections while Settings is open. */
let lastScopeProject: string | null = null;

export function useScopeProject() {
  const projects = useStore((s) => s.projects);
  const currentConv = useStore((s) => s.conversations.find((c) => c.id === s.currentId));
  const draft = useStore((s) => s.draftProjectId);
  const [pid, setPid] = useState<string | null>(() => lastScopeProject ?? currentConv?.projectId ?? draft ?? null);
  useEffect(() => {
    if (pid && !projects.some((p) => p.id === pid)) setPid(null);
  }, [projects, pid]);
  const set = (v: string | null) => {
    lastScopeProject = v;
    setPid(v);
  };
  return [pid, set] as const;
}

export function ProjectPicker({ value, onChange, label = 'Show for' }: { value: string | null; onChange: (v: string | null) => void; label?: string }) {
  const projects = useStore((s) => s.projects);
  return (
    <Dropdown
      label={label}
      align="right"
      variant="field"
      icon={value ? <Folder size={14} /> : <Globe size={14} />}
      value={value ?? ''}
      options={[
        { value: '', label: 'Global only', hint: 'Your user-level Claude Code configuration' },
        ...projects.map((p) => ({ value: p.id, label: p.name, hint: `Global plus ${p.path}` })),
      ]}
      onChange={(v) => onChange(v || null)}
    />
  );
}

/** Toolbar above a section's content. The section title itself comes from the Settings header. */
export function SectionHeader({ desc, right }: { title?: string; desc?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <div className="min-w-0 flex-1 text-xs leading-relaxed text-muted">{desc}</div>
      {right && <div className="flex shrink-0 items-center gap-1">{right}</div>}
    </div>
  );
}

/** Same frame as Settings' Group. */
export const cardCls = 'rounded-lg shadow-[0_0_0_1px_var(--line-strong)]';
export const rowCls = 'border-b border-line px-4 py-3 last:border-0';

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx(cardCls, className)}>{children}</div>;
}

export function ScopeBadge({ scope }: { scope: string }) {
  const label = scope === 'user' ? 'Global' : scope === 'project' ? 'Project' : scope === 'local' ? 'Local' : scope === 'plugin' ? 'Plugin' : scope;
  return (
    <span
      className={cx('rounded px-1.5 py-px text-2xs font-medium', scope === 'user' ? 'bg-hover text-muted' : 'bg-accent-soft text-accent')}
      title={scope === 'local' ? 'Only for you, in this project (not shared through the repository)' : undefined}
    >
      {label}
    </span>
  );
}

export function StatusDot({ status }: { status: string }) {
  const tone = status === 'connected' || status === 'ok' ? 'good' : status === 'failed' ? 'bad' : status === 'needs-auth' ? 'accent' : 'idle';
  return <UiStatusDot tone={tone} pulse={status === 'pending'} />;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-fg">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-2xs leading-snug text-faint">{hint}</span>}
    </label>
  );
}

const focusRing = 'outline-none transition-shadow focus-visible:outline-none focus:shadow-[0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)] disabled:opacity-60';
export const inputCls = `h-8 w-full rounded-md bg-raised px-3 text-sm shadow-[0_0_0_1px_var(--line-strong)] ${focusRing}`;
export const areaCls = `scroll-thin w-full rounded-md bg-code p-3 font-mono text-xs leading-[1.6] shadow-[0_0_0_1px_var(--line-strong)] ${focusRing}`;

/** Empty list. Pass `mascot` only for the "nothing set up yet" moments, not for empty search results. */
export function Empty({ children, mascot }: { children: ReactNode; mascot?: MascotState }) {
  return (
    <div className={cx(cardCls, 'mascot-host px-6 py-8 text-center text-sm text-muted')}>
      {mascot && <Mascot state={mascot} size={36} interactive className="mb-2" />}
      <div>{children}</div>
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-4 text-sm text-muted">
      <Mascot state="working" size={20} animated /> {label ?? 'Loading…'}
    </div>
  );
}

/** Runs an action, shows errors as a toast, and returns the result (undefined on error). */
export async function attempt<T>(fn: () => Promise<T>, okMsg?: string | ((r: T) => string | null)): Promise<T | undefined> {
  try {
    const r = await fn();
    const msg = typeof okMsg === 'function' ? okMsg(r) : okMsg;
    if (msg) toast(msg);
    return r;
  } catch (e) {
    toast(errMsg(e));
    return undefined;
  }
}

export function RestrictedNote({ projectId }: { projectId: string | null }) {
  const t = useStore((s) => (projectId ? s.trust[projectId] : undefined));
  if (!projectId || !t || t.status === 'none' || t.status === 'trusted') return null;
  return (
    <p className="mb-4 rounded-md bg-accent-soft px-3 py-2.5 text-xs leading-relaxed text-fg">
      This project is <b>{t.status === 'changed' ? 'not trusted since its configuration changed' : 'not trusted'}</b>. Its own hooks, MCP servers, skills, agents and commands are listed here,
      but Claude Code does not load them until you trust the project.{' '}
      <button type="button" className="font-medium text-accent underline-offset-2 hover:underline" onClick={() => setState({ settingsSection: 'projects' })}>
        Review in Projects
      </button>
    </p>
  );
}
