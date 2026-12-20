import { ShieldQuestion } from 'lucide-react';
import { useEffect } from 'react';
import type { PermissionRequest } from '../../shared/types';
import { answerPermission } from '../store';
import { DiffView } from './Activity';
import { Markdown } from './Markdown';
import { Button, Kbd } from './ui';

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
        {s(i.description) && <p className="mb-2 text-[13.5px] text-muted">{s(i.description)}</p>}
        <pre className="scroll-thin max-h-56 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-[12.5px]">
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
        <p className="mb-2 font-mono text-[12.5px] text-muted">{s(i.file_path)}</p>
        <DiffView change={{ path: s(i.file_path), kind: 'modified', diff, additions: 0, deletions: 0 }} maxHeight={260} />
      </>
    );
  }
  if (r.toolName === 'Write') {
    return (
      <>
        <p className="mb-2 font-mono text-[12.5px] text-muted">{s(i.file_path)}</p>
        <pre className="scroll-thin max-h-56 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-[12px]">{s(i.content).slice(0, 4000)}</pre>
      </>
    );
  }
  if (r.toolName === 'ExitPlanMode' && s(i.plan)) {
    return (
      <div className="scroll-thin max-h-72 overflow-auto rounded-lg border border-line px-4 py-3">
        <Markdown text={s(i.plan)} />
      </div>
    );
  }
  if (r.toolName === 'WebFetch') return <p className="break-all font-mono text-[12.5px]">{s(i.url)}</p>;
  if (r.toolName === 'WebSearch') return <p className="text-[13.5px]">“{s(i.query)}”</p>;
  return (
    <pre className="scroll-thin max-h-56 overflow-auto rounded-lg bg-code px-3 py-2 font-mono text-[12px] text-muted">{JSON.stringify(i, null, 2)}</pre>
  );
}

export function PermissionCard({ r, active }: { r: PermissionRequest; active: boolean }) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if (e.key === 'Enter') void answerPermission(r.requestId, 'allow');
      else if (e.key === 'Escape') void answerPermission(r.requestId, 'deny');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, r.requestId]);

  return (
    <div className="fade-in my-3 rounded-2xl border border-line-strong bg-raised p-4 shadow-[0_2px_12px_rgba(0,0,0,0.05)]" role="alertdialog" aria-label={title(r)}>
      <div className="mb-3 flex items-center gap-2">
        <ShieldQuestion size={17} className="text-accent" />
        <h3 className="text-[14.5px] font-semibold">{title(r)}</h3>
      </div>
      <Body r={r} />
      {(r.reason || r.blockedPath) && (
        <p className="mt-2 text-[12.5px] text-faint">{r.blockedPath ? `Path outside the allowed folders: ${r.blockedPath}` : r.reason}</p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => answerPermission(r.requestId, 'deny')}>
          Deny {active && <Kbd>Esc</Kbd>}
        </Button>
        {r.canRemember && (
          <Button onClick={() => answerPermission(r.requestId, 'allowSession')} title="Don't ask again for similar actions in this session">
            Always allow in this chat
          </Button>
        )}
        <Button variant="primary" onClick={() => answerPermission(r.requestId, 'allow')}>
          Allow once {active && <Kbd>Enter</Kbd>}
        </Button>
      </div>
    </div>
  );
}
