// Tool activity: what the agent actually did, on a quiet vertical rail between the prose.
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
  Map as MapIcon,
  Search,
  SquareTerminal,
  Wrench,
} from 'lucide-react';
import { memo, useMemo, useState, type ReactNode } from 'react';
import type { Block, FileChange } from '../../shared/types';
import { CopyButton, Markdown } from './Markdown';
import { Spinner, cx } from './ui';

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
  const s = 14;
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

/* ------------------------------------------------------------------ diff */
type DiffLine = { kind: 'add' | 'del' | 'ctx' | 'hunk'; text: string; n?: number };

function parseDiff(diff: string): DiffLine[] {
  const all = diff.split('\n');
  const first = all.findIndex((l) => l.startsWith('@@'));
  const lines = first >= 0 ? all.slice(first) : all; // drop the ===/---/+++ header
  let oldN = 0;
  let newN = 0;
  let numbered = false;
  const out: DiffLine[] = [];
  for (const l of lines) {
    if (l.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
      numbered = !!m;
      if (m) {
        oldN = Number(m[1]);
        newN = Number(m[2]);
      }
      out.push({ kind: 'hunk', text: l });
    } else if (l.startsWith('+')) out.push({ kind: 'add', text: l.slice(1), n: numbered ? newN++ : undefined });
    else if (l.startsWith('-')) out.push({ kind: 'del', text: l.slice(1), n: numbered ? oldN++ : undefined });
    else {
      out.push({ kind: 'ctx', text: l.startsWith(' ') ? l.slice(1) : l, n: numbered ? newN : undefined });
      newN++;
      oldN++;
    }
  }
  // trailing empty context line produced by the final newline
  while (out.length && out[out.length - 1].kind === 'ctx' && out[out.length - 1].text === '') out.pop();
  return out;
}

export function DiffView({ change, maxHeight = 420 }: { change: FileChange; maxHeight?: number }) {
  const lines = useMemo(() => parseDiff(change.diff), [change.diff]);
  return (
    <div className="scroll-thin overflow-auto rounded-md bg-code font-mono text-xs leading-[1.6] shadow-[inset_0_0_0_1px_var(--line)]" style={{ maxHeight }}>
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((l, idx) =>
            l.kind === 'hunk' ? (
              <tr key={idx}>
                <td colSpan={3} className="select-none px-3 pb-0.5 pt-1.5 text-2xs text-faint">
                  {l.text.replace(/^@@ (.*?) @@.*/, '$1')}
                </td>
              </tr>
            ) : (
              <tr
                key={idx}
                className={cx(
                  l.kind === 'add' && 'bg-[color-mix(in_srgb,var(--good)_12%,transparent)]',
                  l.kind === 'del' && 'bg-[color-mix(in_srgb,var(--bad)_11%,transparent)]',
                )}
              >
                <td className="w-[1%] select-none whitespace-nowrap pl-3 pr-2 text-right text-faint tabular">{l.n}</td>
                <td
                  className={cx(
                    'w-[1%] select-none pr-2 text-center',
                    l.kind === 'add' && 'text-good',
                    l.kind === 'del' && 'text-bad',
                  )}
                >
                  {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}
                </td>
                <td className={cx('whitespace-pre pr-4', l.kind === 'ctx' ? 'text-muted' : 'text-fg')}>{l.text || ' '}</td>
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

/** File changes of a tool call: the edit of a file tool, or what a terminal command changed. */
export function toolChanges(t: ToolBlock): FileChange[] {
  return t.changes?.length ? t.changes : t.change ? [t.change] : [];
}

export function ChangeStat({ change }: { change: FileChange }) {
  return (
    <span className="shrink-0 font-mono text-2xs tabular">
      {change.additions > 0 && <span className="text-good">+{change.additions}</span>}
      {change.additions > 0 && change.deletions > 0 && ' '}
      {change.deletions > 0 && <span className="text-bad">−{change.deletions}</span>}
    </span>
  );
}

/* ------------------------------------------------------------ code panes */
function Pane({ title, children, copy, tone }: { title: string; children: ReactNode; copy?: string; tone?: 'bad' }) {
  return (
    <div className="overflow-hidden rounded-md bg-code shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="flex h-7 items-center justify-between pl-3 pr-1">
        <span className={cx('text-2xs font-medium', tone === 'bad' ? 'text-bad' : 'text-faint')}>{title}</span>
        {copy && <CopyButton text={copy} compact />}
      </div>
      {children}
    </div>
  );
}

const OUTPUT_PREVIEW = 14;

function Output({ text, tone }: { text: string; tone?: 'bad' }) {
  const lines = useMemo(() => text.replace(/\n+$/, '').split('\n'), [text]);
  const [all, setAll] = useState(false);
  const long = lines.length > OUTPUT_PREVIEW + 4;
  const shown = long && !all ? lines.slice(0, OUTPUT_PREVIEW).join('\n') : lines.join('\n');
  return (
    <Pane title={tone === 'bad' ? 'Error' : 'Output'} copy={text} tone={tone}>
      <pre className={cx('scroll-thin max-h-96 overflow-auto whitespace-pre-wrap break-words px-3 pb-2.5 font-mono text-xs leading-[1.6]', tone === 'bad' ? 'text-bad' : 'text-muted')}>
        {shown}
      </pre>
      {long && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          className="flex h-7 w-full items-center justify-center border-t border-line text-2xs font-medium text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          {all ? 'Show less' : `Show all ${lines.length} lines`}
        </button>
      )}
    </Pane>
  );
}

function ToolDetails({ t }: { t: ToolBlock }) {
  const i = t.input ?? {};
  if (t.name === 'TodoWrite' && Array.isArray(i.todos)) {
    return (
      <ul className="space-y-1 rounded-md bg-code px-3 py-2.5 text-sm shadow-[inset_0_0_0_1px_var(--line)]">
        {(i.todos as Array<{ content?: string; status?: string }>).map((td, k) => (
          <li key={k} className={cx('flex items-start gap-2.5', td.status === 'completed' && 'text-muted line-through decoration-faint')}>
            <span
              aria-hidden
              className={cx(
                'mt-[5px] flex h-3 w-3 shrink-0 items-center justify-center rounded-full border',
                td.status === 'completed' ? 'border-accent bg-accent' : td.status === 'in_progress' ? 'border-accent' : 'border-line-strong',
              )}
            >
              {td.status === 'in_progress' && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
            </span>
            {td.content}
          </li>
        ))}
      </ul>
    );
  }
  if (t.name === 'ExitPlanMode' && typeof i.plan === 'string') {
    return (
      <div className="rounded-md px-4 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
        <Markdown text={i.plan} />
      </div>
    );
  }
  const isCmd = t.name === 'Bash' || t.name === 'PowerShell';
  const failed = t.status === 'error' || t.status === 'denied';
  return (
    <div className="space-y-2">
      {isCmd && (
        <Pane title={t.name === 'PowerShell' ? 'PowerShell' : 'Command'} copy={str(i.command)}>
          <pre className="scroll-thin overflow-x-auto px-3 pb-2.5 font-mono text-xs leading-[1.6] text-fg">
            <span className="select-none text-faint">$ </span>
            {str(i.command)}
          </pre>
        </Pane>
      )}
      {t.change && <DiffView change={t.change} maxHeight={360} />}
      {!t.change && !isCmd && Object.keys(i).length > 0 && (
        <Pane title="Input">
          <pre className="scroll-thin max-h-48 overflow-auto px-3 pb-2.5 font-mono text-xs leading-[1.6] text-muted">{JSON.stringify(i, null, 2)}</pre>
        </Pane>
      )}
      {t.result && !(t.change && t.status === 'done') && <Output text={t.result} tone={failed ? 'bad' : undefined} />}
      {isCmd && t.changes && t.changes.length > 0 && (
        <Pane title={`Files changed (${t.changes.length})`}>
          <ul className="space-y-0.5 px-3 pb-2.5 text-xs">
            {t.changes.map((c) => (
              <li key={c.path} className="flex min-w-0 items-center gap-2">
                <span className="w-14 shrink-0 text-faint">{c.renamedFrom ? 'Moved' : c.renamedTo ? 'Moved' : c.kind === 'added' ? 'Created' : c.kind === 'deleted' ? 'Deleted' : 'Changed'}</span>
                <span className="min-w-0 truncate font-mono text-fg/90">{c.renamedTo ? `${c.path} → ${c.renamedTo}` : c.path}</span>
                <ChangeStat change={c} />
              </li>
            ))}
          </ul>
        </Pane>
      )}
    </div>
  );
}

function StatusIcon({ t, icon }: { t: ToolBlock; icon: ReactNode }) {
  if (t.status === 'running') return <Spinner size={13} className="text-accent" />;
  if (t.status === 'denied') return <Ban size={14} className="text-faint" />;
  if (t.status === 'error') return <CircleAlert size={14} className="text-bad" />;
  return <>{icon}</>;
}

export const ToolRow = memo(function ToolRow({ t }: { t: ToolBlock }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const d = describeTool(t);
  const monoTarget = d.kind === 'command' && !t.input?.description;
  return (
    <div className="enter relative">
      <button
        type="button"
        onClick={() => {
          setSeen(true);
          setOpen((o) => !o);
        }}
        className={cx(
          'group flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-md py-1 pl-1 pr-2 text-left text-sm transition-colors duration-100',
          open ? 'text-fg' : 'text-muted hover:bg-hover hover:text-fg',
        )}
        aria-expanded={open}
      >
        <span className="relative z-[1] flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-bg text-muted shadow-[0_0_0_1px_var(--line-strong)] group-hover:text-fg">
          <StatusIcon t={t} icon={d.icon} />
        </span>
        <span className="shrink-0">{d.verb}</span>
        {d.target && <span className={cx('min-w-0 truncate text-fg/90', monoTarget && 'font-mono text-xs')}>{d.target}</span>}
        {t.change && <ChangeStat change={t.change} />}
        {t.status === 'denied' && <span className="shrink-0 text-xs text-faint">Denied</span>}
        <ChevronRight size={14} data-open={open} className="chev ml-auto shrink-0 text-faint opacity-0 transition-opacity group-hover:opacity-100 data-[open=true]:opacity-100" />
      </button>
      <div className="reveal" data-open={open}>
        <div>
          <div className="pb-2 pl-10 pt-1">{seen && <ToolDetails t={t} />}</div>
        </div>
      </div>
    </div>
  );
});

function summarize(tools: ToolBlock[]) {
  const counts = { read: 0, search: 0, edit: 0, command: 0, web: 0, other: 0 };
  for (const t of tools) counts[describeTool(t).kind]++;
  const parts: string[] = [];
  const p = (n: number, one: string, many: string) => n && parts.push(`${n} ${n === 1 ? one : many}`);
  p(counts.edit, 'file edited', 'files edited');
  p(counts.read, 'file read', 'files read');
  p(counts.command, 'command', 'commands');
  p(counts.search, 'search', 'searches');
  p(counts.web, 'web lookup', 'web lookups');
  p(counts.other, 'other step', 'other steps');
  return parts.join(', ');
}

/** A run of consecutive tool calls on a rail. Long finished runs fold into one summary line. */
export function ActivityGroup({ tools }: { tools: ToolBlock[] }) {
  const anyRunning = tools.some((t) => t.status === 'running');
  const failed = tools.filter((t) => t.status === 'error').length;
  const collapsible = tools.length >= 3 && !anyRunning;
  const [open, setOpen] = useState(false);
  const expanded = !collapsible || open;
  return (
    <div className="my-3">
      {collapsible && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="group flex min-h-8 w-full items-center gap-2.5 rounded-md py-1 pl-1 pr-2 text-left text-sm text-muted transition-colors duration-100 hover:bg-hover hover:text-fg"
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-faint shadow-[0_0_0_1px_var(--line-strong)] group-hover:text-fg">
            <ChevronRight size={13} data-open={open} className="chev" />
          </span>
          <span className="shrink-0">{tools.length} steps</span>
          <span className="min-w-0 truncate text-faint">{summarize(tools)}</span>
          {failed > 0 && <span className="shrink-0 text-xs text-bad">{failed} failed</span>}
        </button>
      )}
      <div className={collapsible ? 'reveal' : undefined} data-open={expanded}>
        <div>
          <div className="relative">
            {tools.length > 1 && <span aria-hidden className="absolute bottom-4 left-[16px] top-4 w-px bg-line-strong" />}
            {tools.map((t) => (
              <ToolRow key={t.id} t={t} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
