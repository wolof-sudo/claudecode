import { ChevronRight, FolderOpen, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FileChange } from '../../shared/types';
import { api } from '../api';
import { setState, useStore } from '../store';
import { ChangeStat, DiffView, toolChanges } from './Activity';
import { MascotEmpty } from './mascot/MascotParts';
import { IconButton, cx } from './ui';

interface Agg {
  path: string;
  kind: FileChange['kind'];
  additions: number;
  deletions: number;
  edits: FileChange[];
}

const KIND = {
  added: { letter: 'A', cls: 'text-good bg-[color-mix(in_srgb,var(--good)_14%,transparent)]', label: 'Added' },
  modified: { letter: 'M', cls: 'text-warn bg-[color-mix(in_srgb,var(--warn)_14%,transparent)]', label: 'Modified' },
  deleted: { letter: 'D', cls: 'text-bad bg-bad-soft', label: 'Deleted' },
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
      if (b.type !== 'tool') continue;
      for (const c of toolChanges(b)) {
      const cur = m.get(c.path);
      if (!cur) m.set(c.path, { path: c.path, kind: c.kind, additions: c.additions, deletions: c.deletions, edits: [c] });
      else {
        cur.additions += c.additions;
        cur.deletions += c.deletions;
        cur.edits.push(c);
        cur.kind = cur.kind === 'added' && c.kind !== 'deleted' ? 'added' : c.kind;
      }
      }
    }
    return [...m.values()];
  }, [messages, live]);

  const totals = files.reduce((a, f) => ({ additions: a.additions + f.additions, deletions: a.deletions + f.deletions }), { additions: 0, deletions: 0 });

  if (!id) return null;
  return (
    <aside
      aria-label="Changed files"
      className="changes-panel flex w-[min(440px,38vw)] min-w-[340px] shrink-0 flex-col border-l border-line bg-panel max-[1180px]:absolute max-[1180px]:inset-y-0 max-[1180px]:right-0 max-[1180px]:z-20 max-[1180px]:w-[min(440px,calc(100%-48px))] max-[1180px]:shadow-[var(--shadow-dialog)]"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 pl-4 pr-2">
        <h2 className="text-sm font-semibold">Changed files</h2>
        <span className="rounded-xs bg-hover px-1.5 text-2xs font-medium leading-[18px] text-muted tabular">{files.length}</span>
        {files.length > 0 && <ChangeStat change={{ ...totals, path: '', kind: 'modified', diff: '' }} />}
        <div className="flex-1" />
        {conv?.projectId && (
          <IconButton label="Show project in Explorer" size="sm" onClick={() => api.projects.reveal(conv.projectId!)}>
            <FolderOpen size={15} />
          </IconButton>
        )}
        <IconButton label="Close" size="sm" onClick={() => setState({ changesOpen: false })}>
          <X size={15} />
        </IconButton>
      </div>
      <p className="px-4 pb-3 text-xs leading-snug text-faint">
        Files changed in this chat by Claude’s file tools and by its terminal commands (created, changed, deleted or moved). Folders like node_modules and .git are not watched.
      </p>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto border-t border-line px-2 pb-4 pt-2">
        {files.length === 0 && <MascotEmpty state="sleeping" title="No file changes yet." size={36} />}
        {files.map((f) => {
          const k = KIND[f.kind];
          const isOpen = open === f.path;
          const parts = f.path.split(/[\\/]/);
          const name = parts.pop();
          const dir = parts.join('/');
          return (
            <div key={f.path} className="mb-px">
              <button
                type="button"
                onClick={() => setOpen(isOpen ? null : f.path)}
                aria-expanded={isOpen}
                className={cx('group flex h-9 w-full items-center gap-2 rounded-md px-2 text-left transition-colors duration-100', isOpen ? 'bg-selected' : 'hover:bg-hover')}
              >
                <ChevronRight size={13} data-open={isOpen} className="chev shrink-0 text-faint" />
                <span data-tip={k.label} className={cx('flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-xs font-mono text-2xs font-semibold', k.cls)}>
                  {k.letter}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs" data-tip={f.path}>
                  {dir && <span className="text-faint">{dir}/</span>}
                  <span className="text-fg">{name}</span>
                </span>
                <ChangeStat change={{ ...f, diff: '', kind: f.kind }} />
              </button>
              <div className="reveal" data-open={isOpen}>
                <div>
                  <div className="space-y-2 py-2 pl-7 pr-1">
                    {isOpen && f.edits.map((e, i) => <DiffView key={i} change={e} maxHeight={480} />)}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
