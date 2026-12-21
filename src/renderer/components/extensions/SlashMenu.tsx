// "/" autocomplete for the composer. The list is what Claude Code itself reports
// for the chat's project (built-in commands, custom and plugin commands, skills),
// so it only offers commands that really work in this session.
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { SlashCommandInfo } from '../../../shared/types';
import { loadInspect, useStore } from '../../store';
import { cx } from '../ui';

const MAX = 8;

export function useSlashMenu(text: string, setText: (t: string) => void): { menu: ReactNode; onKeyDown: (e: ReactKeyboardEvent) => boolean } {
  const projectId = useStore((s) => {
    const c = s.conversations.find((x) => x.id === s.currentId);
    return c ? c.projectId : s.draftProjectId;
  });
  const live = useStore((s) => s.inspect[projectId ?? '']);
  const [sel, setSel] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const query = /^\/([^\s]*)$/.exec(text)?.[1];
  const open = query !== undefined && dismissed !== text;

  useEffect(() => {
    if (open && !live) void loadInspect(projectId ?? null);
  }, [open, live, projectId]);
  useEffect(() => setSel(0), [query]);

  const all: SlashCommandInfo[] = live?.commands ?? [];
  const q = (query ?? '').toLowerCase();
  const items = open
    ? [...all.filter((c) => c.name.toLowerCase().startsWith(q)), ...all.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q))].slice(0, MAX)
    : [];

  const pick = (c: SlashCommandInfo) => {
    setText(`/${c.name} `);
    setDismissed(null);
  };

  const onKeyDown = (e: ReactKeyboardEvent): boolean => {
    if (!open || !items.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
      return true;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && query !== items[sel]?.name)) {
      e.preventDefault();
      pick(items[Math.min(sel, items.length - 1)]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(text);
      return true;
    }
    return false;
  };

  const menu =
    open && (items.length > 0 || !live) ? (
      <div role="listbox" aria-label="Slash commands" className="pop absolute inset-x-2 bottom-full z-20 mb-2 overflow-hidden rounded-lg bg-raised py-1 shadow-[var(--shadow-pop),0_0_0_1px_var(--line-strong)]">
        {!live && <div className="px-3 py-2 text-xs text-muted">Asking Claude Code for commands…</div>}
        {items.map((c, i) => (
          <button
            key={c.name}
            type="button"
            role="option"
            aria-selected={i === sel}
            onMouseDown={(e) => (e.preventDefault(), pick(c))}
            onMouseEnter={() => setSel(i)}
            className={cx('flex w-full items-baseline gap-3 px-3 py-1.5 text-left', i === sel ? 'bg-selected' : '')}
          >
            <span className="shrink-0 font-mono text-sm text-fg">/{c.name}</span>
            {c.argumentHint && <span className="shrink-0 font-mono text-2xs text-faint">{c.argumentHint}</span>}
            <span className="min-w-0 flex-1 truncate text-xs text-muted">{c.description}</span>
          </button>
        ))}
        {live?.error && <div className="px-3 py-1.5 text-2xs text-bad">{live.error}</div>}
      </div>
    ) : null;

  return { menu, onKeyDown };
}
