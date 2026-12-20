import { Brain, ChevronRight, CircleAlert, Paperclip, Pencil, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { Block, ChatMessage } from '../../shared/types';
import { ActivityGroup } from './Activity';
import { CopyButton, Markdown } from './Markdown';
import { Button, cx } from './ui';

type ToolBlock = Extract<Block, { type: 'tool' }>;
type Segment = { kind: 'text'; text: string } | { kind: 'thinking'; text: string } | { kind: 'tools'; tools: ToolBlock[] };

function segment(blocks: Block[]): Segment[] {
  const out: Segment[] = [];
  for (const b of blocks) {
    if (b.type === 'tool') {
      const last = out[out.length - 1];
      if (last?.kind === 'tools') last.tools.push(b);
      else out.push({ kind: 'tools', tools: [b] });
    } else if (b.type === 'text') {
      if (b.text) out.push({ kind: 'text', text: b.text });
    } else if (b.text) out.push({ kind: 'thinking', text: b.text });
  }
  return out;
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-1.5 -ml-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[13.5px] text-muted hover:bg-hover hover:text-fg"
      >
        <Brain size={15} />
        <span>{live ? 'Thinking…' : 'Thought process'}</span>
        <ChevronRight size={14} className={cx('transition', open && 'rotate-90')} />
      </button>
      {open && <div className="ml-2 mt-1 whitespace-pre-wrap border-l-2 border-line pl-4 text-[13.5px] leading-relaxed text-muted">{text}</div>}
    </div>
  );
}

export function WorkingDots() {
  return (
    <div className="thinking-dots flex h-7 items-center gap-1" aria-label="Claude is working">
      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
    </div>
  );
}

export function AssistantMessage({
  blocks,
  live,
  error,
  onRegenerate,
}: {
  blocks: Block[];
  live: boolean;
  error?: string | null;
  onRegenerate?: () => void;
}) {
  const segs = segment(blocks);
  const fullText = blocks
    .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
  const lastIsTool = segs[segs.length - 1]?.kind === 'tools';
  return (
    <div className="group/msg fade-in">
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <div key={i} className="my-2">
            <Markdown text={s.text} />
          </div>
        ) : s.kind === 'thinking' ? (
          <Thinking key={i} text={s.text} live={live && i === segs.length - 1} />
        ) : (
          <ActivityGroup key={i} tools={s.tools} />
        ),
      )}
      {live && (segs.length === 0 || lastIsTool || segs[segs.length - 1]?.kind === 'thinking') && <WorkingDots />}
      {error && (
        <div
          className={cx(
            'mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-[13.5px]',
            error === 'Stopped' ? 'text-muted' : 'border border-[color-mix(in_srgb,var(--bad)_30%,transparent)] text-bad',
          )}
        >
          {error !== 'Stopped' && <CircleAlert size={15} className="mt-0.5 shrink-0" />}
          <span className="whitespace-pre-wrap">{error === 'Stopped' ? 'Stopped.' : error}</span>
        </div>
      )}
      {!live && (
        <div className="-ml-1.5 mt-1 flex h-7 items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100">
          {fullText && <CopyButton text={fullText} />}
          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-muted hover:bg-hover hover:text-fg"
            >
              <RotateCcw size={13} />
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function UserMessage({ message, onEdit, canEdit }: { message: ChatMessage; onEdit: (text: string) => void; canEdit: boolean }) {
  const text = message.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  if (editing) {
    return (
      <div className="ml-auto w-full max-w-[85%] rounded-2xl border border-line-strong bg-raised p-2">
        <textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setEditing(false);
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && draft.trim()) {
              setEditing(false);
              onEdit(draft);
            }
          }}
          rows={Math.min(12, Math.max(2, draft.split('\n').length))}
          className="w-full resize-none bg-transparent px-2 py-1 text-[15px] leading-relaxed outline-none"
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!draft.trim()}
            onClick={() => {
              setEditing(false);
              onEdit(draft);
            }}
          >
            Send
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="group/user fade-in flex flex-col items-end">
      <div className="max-w-[85%] rounded-2xl bg-hover px-4 py-2.5 text-[15px] leading-relaxed">
        <div className="whitespace-pre-wrap break-words">{text}</div>
        {message.attachments && message.attachments.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.attachments.map((a) => (
              <span key={a.path} className="inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-0.5 text-[12px] text-muted">
                <Paperclip size={12} />
                {a.name}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="mt-1 flex h-7 items-center gap-0.5 opacity-0 transition-opacity group-hover/user:opacity-100 focus-within:opacity-100">
        <CopyButton text={text} />
        {canEdit && (
          <button
            type="button"
            onClick={() => {
              setDraft(text);
              setEditing(true);
            }}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] text-muted hover:bg-hover hover:text-fg"
          >
            <Pencil size={13} />
            Edit
          </button>
        )}
      </div>
    </div>
  );
}
