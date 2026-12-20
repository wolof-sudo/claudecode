import { ClipboardList, MessageCircleQuestion, ShieldQuestion } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PermissionRequest, Question } from '../../shared/types';
import { answerPermission } from '../store';
import { DiffView } from './Activity';
import { Markdown } from './Markdown';
import { Button, Kbd, cx } from './ui';

function title(r: PermissionRequest) {
  switch (r.toolName) {
    case 'Bash':
    case 'PowerShell':
      return 'Run this command?';
    case 'Write':
      return 'Create or overwrite this file?';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'Edit this file?';
    case 'WebFetch':
      return 'Fetch this web page?';
    case 'WebSearch':
      return 'Search the web?';
    case 'ExitPlanMode':
      return 'Approve this plan and start working?';
    case 'Read':
    case 'Glob':
    case 'Grep':
      return 'Read outside the project?';
    default:
      return `Allow ${r.toolName.replace(/^mcp__/, '').replace(/__/g, ' › ')}?`;
  }
}

function Body({ r }: { r: PermissionRequest }) {
  const i = r.input;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  if (r.toolName === 'Bash' || r.toolName === 'PowerShell') {
    return (
      <>
        {s(i.description) && <p className="mb-2 text-sm text-muted">{s(i.description)}</p>}
        <pre className="scroll-thin max-h-56 overflow-auto rounded-md bg-code px-3 py-2.5 font-mono text-xs leading-[1.6] shadow-[inset_0_0_0_1px_var(--line)]">
          <span className="select-none text-faint">$ </span>
          {s(i.command)}
        </pre>
      </>
    );
  }
  if (r.toolName === 'Edit' && typeof i.old_string === 'string') {
    const diff =
      `--- a\n+++ b\n@@ ${s(i.file_path)} @@\n` +
      s(i.old_string).split('\n').map((l) => '-' + l).join('\n') +
      '\n' +
      s(i.new_string).split('\n').map((l) => '+' + l).join('\n');
    return (
      <>
        <p className="mb-2 truncate font-mono text-xs text-muted" title={s(i.file_path)}>{s(i.file_path)}</p>
        <DiffView change={{ path: s(i.file_path), kind: 'modified', diff, additions: 0, deletions: 0 }} maxHeight={260} />
      </>
    );
  }
  if (r.toolName === 'Write') {
    return (
      <>
        <p className="mb-2 truncate font-mono text-xs text-muted" title={s(i.file_path)}>{s(i.file_path)}</p>
        <pre className="scroll-thin max-h-56 overflow-auto rounded-md bg-code px-3 py-2.5 font-mono text-xs leading-[1.6] shadow-[inset_0_0_0_1px_var(--line)]">{s(i.content).slice(0, 4000)}</pre>
      </>
    );
  }
  if (r.toolName === 'ExitPlanMode' && s(i.plan)) {
    return (
      <div className="scroll-thin max-h-80 overflow-auto rounded-md px-4 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
        <Markdown text={s(i.plan)} />
      </div>
    );
  }
  if (r.toolName === 'WebFetch') return <p className="break-all rounded-md bg-code px-3 py-2.5 font-mono text-xs shadow-[inset_0_0_0_1px_var(--line)]">{s(i.url)}</p>;
  if (r.toolName === 'WebSearch') return <p className="text-sm">“{s(i.query)}”</p>;
  return (
    <pre className="scroll-thin max-h-56 overflow-auto rounded-md bg-code px-3 py-2.5 font-mono text-xs leading-[1.6] text-muted shadow-[inset_0_0_0_1px_var(--line)]">{JSON.stringify(i, null, 2)}</pre>
  );
}

function cardClass(active: boolean) {
  return cx(
    'enter mt-5 rounded-xl bg-panel p-4 transition-[box-shadow,opacity] duration-200',
    active
      ? 'shadow-[0_0_0_1px_color-mix(in_srgb,var(--accent)_50%,transparent),0_0_0_4px_var(--accent-soft),var(--shadow-composer)]'
      : 'opacity-70 shadow-[0_0_0_1px_var(--line-strong)]',
  );
}

function CardHeader({ icon, title, active }: { icon: React.ReactNode; title: string; active: boolean }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">{icon}</span>
      <div className="min-w-0 flex-1">
        <h3 className="text-base font-semibold leading-tight text-fg">{title}</h3>
        <p className="mt-0.5 text-xs text-muted">{active ? 'Claude is waiting for your answer' : 'Queued after the request above'}</p>
      </div>
    </div>
  );
}

/** Enter/Esc only act when the focus is not on another control (audit S7). */
function useCardKeys(active: boolean, onEnter: (() => void) | null, onEsc: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
      if (e.key === 'Enter') {
        // a focused button handles Enter itself; never approve through an unrelated focused control
        if (el && el !== document.body && !el.closest('[data-permission-card]')) return;
        if (tag === 'BUTTON') return;
        if (onEnter) {
          e.preventDefault();
          onEnter();
        }
      } else if (e.key === 'Escape') onEsc();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, onEnter, onEsc]);
}

export function PermissionCard({ r, active }: { r: PermissionRequest; active: boolean }) {
  if (r.kind === 'question' && r.questions) return <QuestionCard r={r} questions={r.questions} active={active} />;
  if (r.kind === 'plan') return <PlanCard r={r} active={active} />;
  return <ToolCard r={r} active={active} />;
}

function ToolCard({ r, active }: { r: PermissionRequest; active: boolean }) {
  useCardKeys(
    active,
    () => void answerPermission(r.requestId, 'allow'),
    () => void answerPermission(r.requestId, 'deny'),
  );
  return (
    <div data-permission-card className={cardClass(active)} role="alertdialog" aria-label={title(r)}>
      <CardHeader icon={<ShieldQuestion size={15} />} title={title(r)} active={active} />
      <Body r={r} />
      {(r.reason || r.blockedPath) && (
        <p className="mt-2.5 text-xs text-muted">{r.blockedPath ? `Path outside the allowed folders: ${r.blockedPath}` : r.reason}</p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => answerPermission(r.requestId, 'deny')}>
          Deny {active && <Kbd>Esc</Kbd>}
        </Button>
        {r.canRemember && (
          <Button onClick={() => answerPermission(r.requestId, 'allowSession')} tip="Don’t ask again for similar actions in this chat">
            Always allow in this chat
          </Button>
        )}
        <Button variant="primary" onClick={() => answerPermission(r.requestId, 'allow')}>
          Allow once {active && <Kbd className="text-accent-fg/80 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)]">Enter</Kbd>}
        </Button>
      </div>
    </div>
  );
}

function PlanCard({ r, active }: { r: PermissionRequest; active: boolean }) {
  const [feedback, setFeedback] = useState('');
  const [revising, setRevising] = useState(false);
  const plan = typeof r.input.plan === 'string' ? r.input.plan : '';
  useCardKeys(active, null, () => void answerPermission(r.requestId, 'deny'));
  return (
    <div data-permission-card className={cardClass(active)} role="alertdialog" aria-label="Review the plan">
      <CardHeader icon={<ClipboardList size={15} />} title="Claude has a plan. Start working on it?" active={active} />
      {plan ? (
        <div className="scroll-thin max-h-80 overflow-auto rounded-md px-4 py-3 shadow-[inset_0_0_0_1px_var(--line)]">
          <Markdown text={plan} />
        </div>
      ) : (
        <p className="text-sm text-muted">The plan is in Claude’s message above.</p>
      )}
      {revising && (
        <textarea
          autoFocus
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          rows={3}
          placeholder="What should change in the plan?"
          aria-label="Plan feedback"
          className="mt-3 w-full resize-none rounded-md bg-raised p-2.5 text-sm shadow-[0_0_0_1px_var(--line-strong)] outline-none transition-shadow focus-visible:outline-none focus:shadow-[0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)]"
        />
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {revising ? (
          <>
            <Button variant="ghost" onClick={() => setRevising(false)}>
              Back
            </Button>
            <Button variant="primary" disabled={!feedback.trim()} onClick={() => answerPermission(r.requestId, 'deny', { feedback })}>
              Send feedback
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setRevising(true)}>
              Keep planning
            </Button>
            <Button onClick={() => answerPermission(r.requestId, 'allow', { mode: 'default' })} tip="Claude starts working and asks before each change">
              Approve, ask before changes
            </Button>
            <Button variant="primary" onClick={() => answerPermission(r.requestId, 'allow', { mode: 'acceptEdits' })} tip="Claude starts working. File edits are applied without asking, commands still ask">
              Approve, auto-accept edits
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function QuestionCard({ r, questions, active }: { r: PermissionRequest; questions: Question[]; active: boolean }) {
  const [sel, setSel] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  useCardKeys(active, null, () => void answerPermission(r.requestId, 'deny'));
  const answerFor = (i: number) => {
    const picked = [...(sel[i] ?? [])];
    if (other[i]?.trim()) picked.push(other[i].trim());
    return picked.join(', ');
  };
  const complete = questions.every((_, i) => answerFor(i));
  const toggle = (i: number, label: string, multi: boolean) =>
    setSel((s) => {
      const cur = s[i] ?? [];
      return { ...s, [i]: multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label] };
    });
  return (
    <div data-permission-card className={cardClass(active)} role="dialog" aria-label="Claude has a question">
      <CardHeader icon={<MessageCircleQuestion size={15} />} title={questions.length === 1 ? 'Claude has a question' : `Claude has ${questions.length} questions`} active={active} />
      <div className="space-y-4">
        {questions.map((q, i) => (
          <fieldset key={i}>
            <legend className="mb-2 text-sm font-medium">
              {q.header && <span className="mr-2 rounded-xs bg-accent-soft px-1.5 py-0.5 text-2xs font-medium text-accent-ink">{q.header}</span>}
              {q.question}
            </legend>
            <div className="grid gap-1.5">
              {q.options.map((o) => {
                const on = (sel[i] ?? []).includes(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    role={q.multiSelect ? 'checkbox' : 'radio'}
                    aria-checked={on}
                    onClick={() => toggle(i, o.label, q.multiSelect)}
                    className={cx(
                      'rounded-md px-3 py-2 text-left transition-[background-color,box-shadow] duration-100',
                      on ? 'bg-accent-soft shadow-[0_0_0_1px_var(--accent)]' : 'shadow-[0_0_0_1px_var(--line-strong)] hover:bg-hover',
                    )}
                  >
                    <span className="block text-sm font-medium">{o.label}</span>
                    {o.description && <span className="block text-xs text-muted">{o.description}</span>}
                    {on && o.preview && <pre className="scroll-thin mt-2 max-h-48 overflow-auto rounded-sm bg-code p-2 font-mono text-xs">{o.preview}</pre>}
                  </button>
                );
              })}
              <input
                value={other[i] ?? ''}
                onChange={(e) => setOther((s) => ({ ...s, [i]: e.target.value }))}
                placeholder="Other…"
                aria-label={`Other answer for: ${q.question}`}
                className="h-9 rounded-md bg-raised px-3 text-sm shadow-[0_0_0_1px_var(--line-strong)] outline-none transition-shadow focus-visible:outline-none focus:shadow-[0_0_0_1px_var(--accent),0_0_0_4px_var(--accent-soft)]"
              />
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => answerPermission(r.requestId, 'deny')}>
          Skip {active && <Kbd>Esc</Kbd>}
        </Button>
        <Button
          variant="primary"
          disabled={!complete}
          onClick={() => answerPermission(r.requestId, 'allow', { answers: Object.fromEntries(questions.map((q, i) => [q.question, answerFor(i)])) })}
        >
          Answer
        </Button>
      </div>
    </div>
  );
}
