// Shared building blocks for the Claude Code extension sections in Settings.
import { Folder, Globe, Loader2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { errMsg, toast, useStore } from '../../store';
import { Dropdown, cx } from '../ui';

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
      icon={value ? <Folder size={14} /> : <Globe size={14} />}
      value={value ?? ''}
      options={[
        { value: '', label: 'All projects (global)', hint: 'Your user-level Claude Code configuration' },
        ...projects.map((p) => ({ value: p.id, label: p.name, hint: `Global plus ${p.path}` })),
      ]}
      onChange={(v) => onChange(v || null)}
    />
  );
}

export function SectionHeader({ title, desc, right }: { title: string; desc?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <h3 className="mb-1 text-[16px] font-semibold">{title}</h3>
        {desc && <p className="text-[13px] leading-relaxed text-muted">{desc}</p>}
      </div>
      {right && <div className="flex shrink-0 items-center gap-1 pr-8">{right}</div>}
    </div>
  );
}

export function ScopeBadge({ scope }: { scope: string }) {
  const label = scope === 'user' ? 'Global' : scope === 'project' ? 'Project' : scope === 'local' ? 'Local' : scope;
  return (
    <span
      className={cx(
        'rounded px-1.5 py-0.5 text-[11px] font-medium',
        scope === 'user' ? 'bg-hover text-muted' : 'bg-accent-soft text-accent',
      )}
      title={scope === 'local' ? 'Only for you, in this project (not shared through the repository)' : undefined}
    >
      {label}
    </span>
  );
}

export function StatusDot({ status }: { status: string }) {
  const color = status === 'connected' || status === 'ok' ? 'bg-good' : status === 'failed' ? 'bg-bad' : status === 'needs-auth' ? 'bg-accent' : 'bg-faint';
  return <span className={cx('inline-block h-2 w-2 shrink-0 rounded-full', color)} />;
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[12px] leading-snug text-faint">{hint}</span>}
    </label>
  );
}

export const inputCls = 'h-9 w-full rounded-lg border border-line-strong bg-panel px-3 text-[13.5px] outline-none focus:border-fg/40 disabled:opacity-60';
export const areaCls = 'scroll-thin w-full rounded-lg border border-line-strong bg-panel p-3 font-mono text-[12.5px] leading-relaxed outline-none focus:border-fg/40';

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">{children}</div>;
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-4 text-[13px] text-muted">
      <Loader2 size={14} className="animate-spin" /> {label ?? 'Loading…'}
    </div>
  );
}

/** Runs an action, shows errors as a toast, and returns whether it succeeded. */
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
    <p className="mb-3 rounded-lg border border-[color-mix(in_srgb,var(--accent)_35%,transparent)] bg-accent-soft px-3 py-2 text-[12.5px] leading-relaxed">
      This project is <b>{t.status === 'changed' ? 'not trusted since its configuration changed' : 'not trusted'}</b>. Its own settings, hooks, MCP servers, skills, agents and commands are listed here
      but Claude Code does not load them until you trust the project (Settings → Projects).
    </p>
  );
}
