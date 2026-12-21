// "@" autocomplete for the message box: mention a file or folder of the open project.
import { File, Folder } from 'lucide-react';
import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { FileEntry } from '../../shared/types';
import { api } from '../api';
import { insertMention, mentionAt, rankFiles } from '../lib/composer';
import { cx } from './ui';

const MAX = 8;

export function useFileMenu(
  projectId: string | null,
  text: string,
  setText: (t: string) => void,
  ta: RefObject<HTMLTextAreaElement | null>,
): { menu: ReactNode; onKeyDown: (e: ReactKeyboardEvent) => boolean; onCaret: () => void } {
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [files, setFiles] = useState<FileEntry[] | null>(null);

  const mention = projectId ? mentionAt(text, Math.min(caret, text.length)) : null;
  const active = mention !== null && dismissed !== mention.start;
  const query = mention?.query ?? '';

  // read the file list again each time a mention starts, so files Claude just created are in it
  useEffect(() => {
    if (!active || !projectId) return;
    let current = true;
    api.projects.files(projectId).then(
      (f) => current && setFiles(f),
      () => current && setFiles([]),
    );
    return () => {
      current = false;
    };
  }, [active, projectId]);
  useEffect(() => setSel(0), [query, active]);
  useEffect(() => {
    if (!mention) setDismissed(null);
  }, [mention]);

  const items = useMemo(() => (active && files ? rankFiles(files, query, MAX) : []), [active, files, query]);

  const pick = (f: FileEntry) => {
    if (!mention) return;
    const next = insertMention(text, mention.start, caret, f.path);
    setText(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret); // the key event that picked the file still reported the old position
    });
  };

  const onKeyDown = (e: ReactKeyboardEvent): boolean => {
    if (!active || !items.length || e.nativeEvent.isComposing) return false;
    if (ta.current && ta.current.selectionStart !== caret) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey)) {
      e.preventDefault();
      pick(items[Math.min(sel, items.length - 1)]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(mention.start);
      return true;
    }
    return false;
  };

  const menu =
    active && items.length > 0 ? (
      <div role="listbox" aria-label="Project files" className="pop absolute inset-x-2 bottom-full z-20 mb-2 overflow-hidden rounded-lg bg-raised py-1 shadow-[var(--shadow-pop),0_0_0_1px_var(--line-strong)]">
        {items.map((f, i) => {
          const cut = f.path.lastIndexOf('/') + 1;
          const Icon = f.isDir ? Folder : File;
          return (
            <button
              key={f.path}
              type="button"
              role="option"
              aria-selected={i === sel}
              onMouseDown={(e) => (e.preventDefault(), pick(f))}
              onMouseEnter={() => setSel(i)}
              className={cx('flex w-full items-center gap-2.5 px-3 py-1.5 text-left', i === sel && 'bg-selected')}
            >
              <Icon size={14} className="shrink-0 text-muted" />
              <span className="shrink-0 text-sm text-fg">{f.path.slice(cut)}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-faint">{f.path.slice(0, cut)}</span>
            </button>
          );
        })}
      </div>
    ) : null;

  return { menu, onKeyDown, onCaret: () => setCaret(ta.current?.selectionStart ?? 0) };
}
