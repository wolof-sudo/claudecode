import {
  Ban,
  Bot,
  ChevronRight,
  CircleAlert,
  FilePen,
  FilePlus2,
  FileSearch,
  FileText,
  Globe,
  ListTodo,
  Loader2,
  Map as MapIcon,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Block, FileChange } from '../../shared/types';
import { Markdown } from './Markdown';
import { cx } from './ui';

type ToolBlock = Extract<Block, { type: 'tool' }>;

const base = (p: unknown) => (typeof p === 'string' ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : '');
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const short = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

export function describeTool(t: Pick<ToolBlock, 'name' | 'input' | 'status' | 'change'>): {
  icon: ReactNode;
  verb: string;
  target: string;
  kind: 'read' | 'search' | 'edit' | 'command' | 'web' | 'other';
} {
  const i = t.input ?? {};
  const running = t.status === 'running';
  const s = 15;
  switch (t.name) {
    case 'Read':
      return { icon: <FileText size={s} />, verb: running ? 'Reading' : 'Read', target: base(i.file_path), kind: 'read' };
    case 'Write':
      return {
        icon: <FilePlus2 size={s} />,
        verb: running ? 'Writing' : t.change?.kind === 'added' ? 'Created' : 'Wrote',
        target: base(i.file_path),
        kind: 'edit',
      };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { icon: <FilePen size={s} />, verb: running ? 'Editing' : 'Edited', target: base(i.file_path ?? i.notebook_path), kind: 'edit' };
    case 'Bash':
    case 'PowerShell':
      return {
        icon: <SquareTerminal size={s} />,
        verb: running ? 'Running' : 'Ran',
        target: short(str(i.description) || str(i.command), 90),
        kind: 'command',
      };
    case 'Glob':
      return { icon: <FileSearch size={s} />, verb: running ? 'Finding files' : 'Found files', target: str(i.pattern), kind: 'search' };
    case 'Grep':
      return { icon: <Search size={s} />, verb: running ? 'Searching code for' : 'Searched code for', target: `“${short(str(i.pattern), 60)}”`, kind: 'search' };
    case 'WebSearch':
      return { icon: <Globe size={s} />, verb: running ? 'Searching the web for' : 'Searched the web for', target: `“${short(str(i.query), 60)}”`, kind: 'web' };
    case 'WebFetch':
      return { icon: <Globe size={s} />, verb: running ? 'Fetching' : 'Fetched', target: short(str(i.url), 70), kind: 'web' };
    case 'Task':
    case 'Agent':
      return { icon: <Bot size={s} />, verb: running ? 'Delegating' : 'Delegated', target: short(str(i.description), 70), kind: 'other' };
    case 'TodoWrite':
      return { icon: <ListTodo size={s} />, verb: 'Updated the task list', target: '', kind: 'other' };
    case 'ExitPlanMode':
      return { icon: <MapIcon size={s} />, verb: 'Proposed a plan', target: '', kind: 'other' };
    default:
      return { icon: <Wrench size={s} />, verb: running ? 'Using' : 'Used', target: t.name.replace(/^mcp__/, '').replace(/__/g, ' › '), kind: 'other' };
  }
}

export function DiffView({ change, maxHeight = 420 }: { change: FileChange; maxHeight?: number }) {
  const all = change.diff.split('\n');
  const first = all.findIndex((l) => l.startsWith('@@'));
  const lines = first >= 0 ? all.slice(first) : all; // drop the ===/---/+++ header
  return (
    <div className="scroll-thin overflow-auto rounded-lg border border-line bg-code font-mono text-[12.5px] leading-[1.55]" style={{ maxHeight }}>
      {lines.map((l, idx) => {
        const kind = l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'ctx';
        return (
          <div
            key={idx}
            className={cx(
              'whitespace-pre px-3',
              kind === 'add' && 'bg-[color-mix(in_srgb,var(--good)_13%,transparent)] text-fg',
              kind === 'del' && 'bg-[color-mix(in_srgb,var(--bad)_12%,transparent)] text-fg',
              kind === 'hunk' && 'py-0.5 text-faint',
              kind === 'ctx' && 'text-muted',
            )}
          >
            {l || ' '}
          </div>
        );
      })}
    </div>
  );
}

export function ChangeStat({ change }: { change: FileChange }) {
  return (
    <span className="font-mono text-[11.5px]">
      {change.additions > 0 && <span className="text-good">+{change.additions}</span>}
      {change.additions > 0 && change.deletions > 0 && ' '}
      {change.deletions > 0 && <span className="text-bad">−{change.deletions}</span>}
    </span>
  );
}

function ToolDetails({ t }: { t: ToolBlock }) {
  const i = t.input ?? {};
  if (t.name === 'TodoWrite' && Array.isArray(i.todos)) {
    return (
      <ul className="space-y-1 text-[13px]">
        {(i.todos as Array<{ content?: string; status?: string }>).map((td, k) => (
          <li key={k} className={cx('flex gap-2', td.status === 'completed' && 'text-muted line-through')}>
            <span>{td.status === 'completed' ? '☑' : td.status === 'in_progress' ? '◐' : '☐'}</span>
            {td.content}
          </li>
        ))}
      </ul>
    );
  }
  if (t.name === 'ExitPlanMode' && typeof i.plan === 'string') return <Markdown text={i.plan} />;
  return (
    <div className="space-y-2">
      {(t.name === 'Bash' || t.name === 'PowerShell') && (
        <pre className="scroll-thin overflow-x-auto rounded-lg bg-code px-3 py-2 font-mono text-[12.5px] text-fg">
          <span className="select-none text-faint">$ </span>
          {str(i.command)}
        </pre>
      )}
      {t.change && <DiffView change={t.change} maxHeight={360} />}
      {!t.change && !['Bash', 'PowerShell'].includes(t.name) && Object.keys(i).length > 0 && (
        <pre className="scroll-thin max-h-48 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-[12px] text-muted">
          {JSON.stringify(i, null, 2)}
        </pre>
      )}
      {t.result && !(t.change && t.status === 'done') && (
        <pre
          className={cx(
            'scroll-thin max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line px-3 py-2 font-mono text-[12px]',
            t.status === 'error' || t.status === 'denied' ? 'text-bad' : 'text-muted',
          )}
        >
          {t.result}
        </pre>
      )}
    </div>
  );
}

export function ToolRow({ t }: { t: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const d = describeTool(t);
  return (
    <div className="fade-in">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13.5px] text-muted hover:bg-hover hover:text-fg"
        aria-expanded={open}
      >
        <span className="shrink-0 opacity-80">
          {t.status === 'running' ? <Loader2 size={15} className="animate-spin" /> : t.status === 'denied' ? <Ban size={15} /> : t.status === 'error' ? <CircleAlert size={15} className="text-bad" /> : d.icon}
        </span>
        <span className="shrink-0">{d.verb}</span>
        {d.target && (
          <span className={cx('min-w-0 truncate', d.kind === 'command' && !t.input?.description ? 'font-mono text-[12.5px]' : 'text-fg/80')}>{d.target}</span>
        )}
        {t.change && <ChangeStat change={t.change} />}
        {t.status === 'denied' && <span className="shrink-0 text-[12px] text-faint">· denied</span>}
        <ChevronRight size={14} className={cx('ml-auto shrink-0 opacity-0 transition group-hover:opacity-60', open && 'rotate-90 opacity-60')} />
      </button>
      {open && (
        <div className="mb-2 ml-8 mt-1">
          <ToolDetails t={t} />
        </div>
      )}
    </div>
  );
}

function summarize(tools: ToolBlock[]) {
  const counts = { read: 0, search: 0, edit: 0, command: 0, web: 0, other: 0 };
  for (const t of tools) counts[describeTool(t).kind]++;
  const parts: string[] = [];
  const p = (n: number, one: string, many: string) => n && parts.push(`${n} ${n === 1 ? one : many}`);
  p(counts.read, 'file read', 'files read');
  p(counts.edit, 'file edited', 'files edited');
  p(counts.command, 'command', 'commands');
  p(counts.search, 'search', 'searches');
  p(counts.web, 'web lookup', 'web lookups');
  p(counts.other, 'other step', 'other steps');
  return parts.join(' · ');
}

/** A run of consecutive tool calls. Long finished runs collapse into one line. */
export function ActivityGroup({ tools }: { tools: ToolBlock[] }) {
  const anyRunning = tools.some((t) => t.status === 'running');
  const collapsible = tools.length >= 3 && !anyRunning;
  const [open, setOpen] = useState(false);
  if (!collapsible || open) {
    return (
      <div className="my-1.5 -ml-2">
        {collapsible && (
          <button type="button" onClick={() => setOpen(false)} className="mb-0.5 px-2 text-[12px] text-faint hover:text-muted">
            Hide steps
          </button>
        )}
        {tools.map((t) => (
          <ToolRow key={t.id} t={t} />
        ))}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="-ml-2 my-1.5 flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] text-muted hover:bg-hover hover:text-fg"
    >
      <ChevronRight size={14} />
      <span>{tools.length} steps</span>
      <span className="text-faint">· {summarize(tools)}</span>
    </button>
  );
}
