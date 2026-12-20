import { Brain, ChevronRight, CircleAlert, Pencil, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { Block, ChatMessage } from '../../shared/types';
import { ActivityGroup } from './Activity';
import { AttachmentChip } from './Composer';
import { CopyButton, Markdown } from './Markdown';
import { Button, Kbd, cx } from './ui';
import { NoticeLine, RestoreFilesButton, UsageLine } from './extensions/ChatExtras';

type ToolBlock = Extract<Block, { type: 'tool' }>;
type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tools'; tools: ToolBlock[] }
  | { kind: 'notice'; notice: Extract<Block, { type: 'notice' }> };

function segment(blocks: Block[]): Segment[] {
  const out: Segment[] = [];
  for (const b of blocks) {
    if (b.type === 'tool') {
      const last = out[out.length - 1];
      if (last?.kind === 'tools') last.tools.push(b);
      else out.push({ kind: 'tools', tools: [b] });
    } else if (b.type === 'text') {
      if (b.text) out.push({ kind: 'text', text: b.text });
    } else if (b.type === 'notice') {
      out.push({ kind: 'notice', notice: b });
    } else if (b.text) out.push({ kind: 'thinking', text: b.text });
  }
  return out;
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group flex min-h-8 items-center gap-2.5 rounded-md py-1 pl-1 pr-2.5 text-sm text-muted transition-colors duration-100 hover:bg-hover hover:text-fg"
      >
        <span className="flex h-6 w-6 items-center justify-center rounded-full shadow-[0_0_0_1px_var(--line-strong)]">
          <Brain size={13} className={cx(live && 'breathe text-accent')} />
        </span>
        <span>{live ? 'Thinking…' : 'Thought process'}</span>
        <ChevronRight size={14} data-open={open} className="chev text-faint" />
      </button>
      <div className="reveal" data-open={open}>
        <div>
          <div className="ml-[16px] mt-1 whitespace-pre-wrap border-l border-line-strong py-1 pl-[22px] text-sm leading-relaxed text-muted">{text}</div>
        </div>
      </div>
    </div>
  );
}

export function WorkingDots() {
  return (
    <div className="working-dots flex h-8 items-center gap-1 pl-[11px]" role="status" aria-label="Claude is working">
      <span className="h-[5px] w-[5px] rounded-full bg-accent" />
      <span className="h-[5px] w-[5px] rounded-full bg-accent" />
      <span className="h-[5px] w-[5px] rounded-full bg-accent" />
    </div>
  );
}

function ActionButton({ icon, children, onClick }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs text-muted transition-colors duration-100 hover:bg-hover hover:text-fg active:bg-press"
    >
      {icon}
      {children}
    </button>
  );
}

export function AssistantMessage({
  blocks,
  live,
  error,
  onRegenerate,
  meta,
}: {
  blocks: Block[];
  live: boolean;
  error?: string | null;
  onRegenerate?: () => void;
  meta?: ChatMessage['meta'];
}) {
  const segs = segment(blocks);
  const fullText = blocks
    .filter((b): b is Extract<Block, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n\n');
  const last = segs[segs.length - 1];
  const stopped = error === 'Stopped';
  return (
    <article className="group/msg mt-5" aria-busy={live || undefined}>
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <div key={i} className="my-3">
            <Markdown text={s.text} streaming={live && i === segs.length - 1} />
          </div>
        ) : s.kind === 'thinking' ? (
          <Thinking key={i} text={s.text} live={live && i === segs.length - 1} />
        ) : s.kind === 'notice' ? (
          <NoticeLine key={i} n={s.notice} />
        ) : (
          <ActivityGroup key={i} tools={s.tools} />
        ),
      )}
      {live && (segs.length === 0 || last?.kind === 'tools') && <WorkingDots />}
      {error &&
        (stopped ? (
          <p className="mt-2 flex items-center gap-2 text-xs text-faint">
            <span className="h-px w-4 bg-line-strong" />
            Stopped
          </p>
        ) : (
          <div role="alert" className="enter mt-3 flex items-start gap-3 rounded-lg bg-bad-soft px-3.5 py-3 text-sm">
            <CircleAlert size={15} className="mt-[3px] shrink-0 text-bad" />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-fg">This turn didn’t finish</p>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-muted">{error}</p>
            </div>
            {onRegenerate && (
              <Button size="sm" onClick={onRegenerate}>
                <RotateCcw size={12} /> Retry
              </Button>
            )}
          </div>
        ))}
      {!live && (fullText || onRegenerate || meta) && (
        <div className="-ml-2 mt-1 flex h-7 items-center gap-0.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/msg:opacity-100">
          {fullText && <CopyButton text={fullText} />}
          {onRegenerate && !error && (
            <ActionButton icon={<RotateCcw size={13} />} onClick={onRegenerate}>
              Retry
            </ActionButton>
          )}
          <UsageLine meta={meta} />
        </div>
      )}
    </article>
  );
}

export function UserMessage({
  message,
  onEdit,
  canEdit,
  canRestore,
}: {
  message: ChatMessage;
  onEdit: (text: string) => void;
  canEdit: boolean;
  canRestore?: boolean;
}) {
  const text = message.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  if (editing) {
    return (
      <div className="enter mt-8 rounded-xl bg-panel p-2 shadow-[0_0_0_1px_color-mix(in_srgb,var(--accent)_55%,transparent),0_0_0_4px_var(--accent-soft)] first:mt-0">
        <textarea
          autoFocus
          value={draft}
          aria-label="Edit message"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.stopPropagation(), setEditing(false));
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && draft.trim()) {
              setEditing(false);
              onEdit(draft);
            }
          }}
          rows={Math.min(12, Math.max(2, draft.split('\n').length))}
          className="w-full resize-none bg-transparent px-2.5 py-1.5 text-read leading-relaxed outline-none focus-visible:outline-none"
        />
        <div className="flex items-center justify-end gap-2 px-1 pb-0.5">
          <span className="mr-auto pl-1.5 text-2xs text-faint">Sending replaces this message and everything after it.</span>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            Cancel <Kbd>Esc</Kbd>
          </Button>
          <Button
            variant="primary"
            size="sm"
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
    <div className="group/user enter mt-8 flex flex-col items-end first:mt-0">
      {message.attachments && message.attachments.length > 0 && (
        <div className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {message.attachments.map((a) => (
            <AttachmentChip key={a.path} path={a.name} />
          ))}
        </div>
      )}
      {text && (
        <div className="max-w-[85%] rounded-xl bg-[color-mix(in_srgb,var(--fg)_6.5%,var(--bg))] px-4 py-2.5 text-read leading-relaxed text-fg">
          <div className="whitespace-pre-wrap break-words">{text}</div>
        </div>
      )}
      <div className="-mr-1 mt-1 flex h-7 items-center gap-0.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/user:opacity-100">
        <CopyButton text={text} />
        {canEdit && (
          <ActionButton
            icon={<Pencil size={13} />}
            onClick={() => {
              setDraft(text);
              setEditing(true);
            }}
          >
            Edit
          </ActionButton>
        )}
        {canRestore && <RestoreFilesButton conversationId={message.conversationId} messageId={message.id} />}
      </div>
    </div>
  );
}
