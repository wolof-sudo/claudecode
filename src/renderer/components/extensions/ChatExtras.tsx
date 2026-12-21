// Small chat additions for Claude Code features: status notices (compaction,
// command output, background tasks, hook failures), a token/context footer and
// "restore files" (rewind to a file checkpoint) on user messages.
import { Archive, CircleAlert, Gauge, History, Info, ListChecks, TerminalSquare, Webhook } from 'lucide-react';
import type { Block, ChatMessage } from '../../../shared/types';
import { api } from '../../api';
import { askConfirm, errMsg, toast } from '../../store';
import { cx } from '../ui';

type Notice = Extract<Block, { type: 'notice' }>;

const ICON = { compact: Archive, command: TerminalSquare, task: ListChecks, hook: Webhook, info: Info, error: CircleAlert } as const;

export function NoticeLine({ n }: { n: Notice }) {
  const Icon = ICON[n.kind] ?? Info;
  const multi = n.text.includes('\n');
  return (
    <div className={cx('my-2 flex items-start gap-2 rounded-md px-2.5 py-1.5 text-xs', n.kind === 'error' ? 'bg-bad-soft text-bad' : 'bg-hover text-muted')}>
      <Icon size={13} className="mt-[2px] shrink-0" />
      {multi ? (
        <pre className="scroll-thin max-h-60 min-w-0 flex-1 overflow-auto whitespace-pre-wrap font-mono text-2xs">{n.text}</pre>
      ) : (
        <span className="min-w-0 flex-1 break-words">{n.text}</span>
      )}
    </div>
  );
}

const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

/** "12.3k in · 820 out · 18% of context". Only what Claude Code reported. */
export function UsageLine({ meta }: { meta: ChatMessage['meta'] | undefined }) {
  if (!meta || meta.inputTokens == null) return null;
  const input = (meta.inputTokens ?? 0) + (meta.cacheReadTokens ?? 0) + (meta.cacheCreationTokens ?? 0);
  const pct = meta.contextWindow ? Math.round((input / meta.contextWindow) * 100) : null;
  const tip = [
    `Input ${meta.inputTokens.toLocaleString()} tokens`,
    meta.cacheReadTokens ? `cache read ${meta.cacheReadTokens.toLocaleString()}` : '',
    meta.cacheCreationTokens ? `cache write ${meta.cacheCreationTokens.toLocaleString()}` : '',
    `output ${(meta.outputTokens ?? 0).toLocaleString()}`,
    meta.contextWindow ? `context window ${meta.contextWindow.toLocaleString()}` : '',
    meta.costUsd != null ? `cost estimate from Claude Code: $${meta.costUsd.toFixed(4)} (API prices; not billed on a subscription)` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="ml-auto inline-flex items-center gap-1 px-1 text-2xs text-faint" data-tip={tip}>
      <Gauge size={12} />
      {fmt(input)} in · {fmt(meta.outputTokens ?? 0)} out{pct != null ? ` · ${pct}% of context` : ''}
    </span>
  );
}

/** Puts project files back to how they were before this user message (Claude Code file checkpoints). */
export function RestoreFilesButton({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const run = async () => {
    try {
      const preview = await api.agent.rewind(conversationId, messageId, true);
      if (!preview.canRewind) {
        toast(preview.error ?? 'Nothing to restore for this message.');
        return;
      }
      const files = preview.filesChanged ?? [];
      const lost = preview.notRestorable ?? [];
      const list = files.slice(0, 12).join('\n') + (files.length > 12 ? `\n… and ${files.length - 12} more` : '');
      const ok = await askConfirm({
        title: 'Restore files to before this message?',
        body: `${files.length} file${files.length === 1 ? '' : 's'} will be put back (${preview.insertions ?? 0} insertions and ${preview.deletions ?? 0} deletions undone):\n${list}${lost.length ? `\n\nCannot be restored (too large, or behind a link): ${lost.slice(0, 6).join(', ')}${lost.length > 6 ? ' …' : ''}` : ''}\n\nEdits by Claude's file tools and files its terminal commands created, changed, deleted or moved are put back. Folders like node_modules and .git are not covered. The chat stays as it is.`,
        confirmLabel: 'Restore files',
        danger: true,
      });
      if (!ok) return;
      const r = await api.agent.rewind(conversationId, messageId, false);
      toast(r.canRewind ? `Restored ${r.filesChanged?.length ?? 0} file(s)` : (r.error ?? 'Could not restore files'));
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <button
      type="button"
      onClick={() => void run()}
      className="inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs text-muted transition-colors duration-100 hover:bg-hover hover:text-fg active:bg-press"
    >
      <History size={13} />
      Restore files
    </button>
  );
}
