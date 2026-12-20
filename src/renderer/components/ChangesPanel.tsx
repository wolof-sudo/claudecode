import { ChevronRight, FolderOpen, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FileChange } from '../../shared/types';
import { api } from '../api';
import { setState, useStore } from '../store';
import { ChangeStat, DiffView } from './Activity';
import { IconButton, cx } from './ui';

interface Agg {
  path: string;
  kind: FileChange['kind'];
  additions: number;
  deletions: number;
  edits: FileChange[];
}

const KIND = {
  added: { letter: 'A', cls: 'text-good', label: 'Added' },
  modified: { letter: 'M', cls: 'text-accent', label: 'Modified' },
  deleted: { letter: 'D', cls: 'text-bad', label: 'Deleted' },
} as const;

export function ChangesPanel() {
  const id = useStore((s) => s.currentId);
  const conv = useStore((s) => s.conversations.find((c) => c.id === s.currentId));
  const messages = useStore((s) => (s.currentId ? s.messages[s.currentId] : undefined));
  const live = useStore((s) => (s.currentId ? s.live[s.currentId] : undefined));
  const [open, setOpen] = useState<string | null>(null);

  const files = useMemo(() => {
    const m = new Map<string, Agg>();
    const all = [...(messages ?? []).flatMap((x) => x.blocks), ...(live?.blocks ?? [])];
    for (const b of all) {
      if (b.type !== 'tool' || !b.change) continue;
      const c = b.change;
      const cur = m.get(c.path);
      if (!cur) m.set(c.path, { path: c.path, kind: c.kind, additions: c.additions, deletions: c.deletions, edits: [c] });
      else {
        cur.additions += c.additions;
        cur.deletions += c.deletions;
        cur.edits.push(c);
        cur.kind = cur.kind === 'added' && c.kind !== 'deleted' ? 'added' : c.kind;
      }
    }
    return [...m.values()];
  }, [messages, live]);

  if (!id) return null;
  return (
    <aside className="flex w-[420px] shrink-0 flex-col border-l border-line bg-panel">
      <div className="flex h-11 items-center gap-2 px-3">
        <h2 className="text-[13.5px] font-medium">Changed files</h2>
        <span className="text-[12px] text-faint">{files.length}</span>
        <div className="flex-1" />
        {conv?.projectId && (
          <IconButton label="Open project folder" onClick={() => api.projects.reveal(conv.projectId!)}>
            <FolderOpen size={16} />
          </IconButton>
        )}
        <IconButton label="Close" onClick={() => setState({ changesOpen: false })}>
          <X size={16} />
        </IconButton>
      </div>
      <p className="px-4 pb-2 text-[12px] leading-snug text-faint">
        Edits made with Claude's file tools in this chat. Changes made by shell commands (for example deleting or moving files) are not tracked here.
      </p>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {files.length === 0 && <p className="px-2 py-6 text-center text-[13px] text-muted">No file changes yet.</p>}
        {files.map((f) => {
          const k = KIND[f.kind];
          const isOpen = open === f.path;
          return (
            <div key={f.path} className="mb-0.5">
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : f.path)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
                title={k.label}
              >
                <ChevronRight size={13} className={cx('shrink-0 text-faint transition', isOpen && 'rotate-90')} />
                <span className={cx('w-3 shrink-0 font-mono text-[12px] font-semibold', k.cls)}>{k.letter}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" dir="rtl" style={{ textAlign: 'left' }}>
                  {f.path}
                </span>
                <ChangeStat change={{ ...f, diff: '', kind: f.kind }} />
              </button>
              {isOpen && (
                <div className="space-y-2 py-2 pl-6 pr-1">
                  {f.edits.map((e, i) => (
                    <DiffView key={i} change={e} maxHeight={480} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
