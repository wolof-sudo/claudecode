// Ctrl+K: one place to jump to any chat, project or action.
import { FileDiff, Folder, FolderPlus, Import, MessageSquare, Monitor, Moon, PanelLeft, Plus, Search, Settings, Sun, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchHit } from '../../shared/types';
import { api } from '../api';
import { addProject, getState, newChat, openConversation, openPalette, openSettings, setState, updateSettings, useStore } from '../store';
import { Mascot } from './mascot/Mascot';
import { Dialog, Kbd, cx } from './ui';

interface Item {
  id: string;
  section: string;
  label: string;
  detail?: string;
  icon: LucideIcon;
  shortcut?: string;
  run: () => void;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD');
const matches = (q: string, ...hay: Array<string | undefined>) => {
  const words = norm(q).split(/\s+/).filter(Boolean);
  const text = norm(hay.filter(Boolean).join(' '));
  return words.every((w) => text.includes(w));
};

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const conversations = useStore((s) => s.conversations);
  const projects = useStore((s) => s.projects);
  const currentId = useStore((s) => s.currentId);
  const settings = useStore((s) => s.settings);
  const hasChanges = useStore((s) => !!s.currentId && !!s.messages[s.currentId]?.some((m) => m.blocks.some((b) => b.type === 'tool' && (!!b.change || !!b.changes?.length))));
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setHits([]);
      setSel(0);
    }
  }, [open]);

  useEffect(() => {
    if (!q.trim()) return setHits([]);
    let current = true; // a slow answer to an older query must not replace newer results
    const t = setTimeout(
      () =>
        void api.conversations.search(q.trim()).then(
          (h) => current && setHits(h),
          () => current && setHits([]),
        ),
      120,
    );
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);

  const close = () => openPalette(false);
  const items = useMemo<Item[]>(() => {
    const actions: Item[] = [
      { id: 'a-new', section: 'Actions', label: 'New chat', icon: Plus, shortcut: 'Ctrl N', run: () => newChat(null) },
      { id: 'a-folder', section: 'Actions', label: 'Open project folder…', icon: FolderPlus, run: () => void addProject() },
      { id: 'a-import', section: 'Actions', label: 'Import chats from claude.ai…', icon: Import, run: () => openSettings('import') },
      { id: 'a-settings', section: 'Actions', label: 'Open settings', icon: Settings, shortcut: 'Ctrl ,', run: () => openSettings() },
      {
        id: 'a-sidebar',
        section: 'Actions',
        label: settings?.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar',
        icon: PanelLeft,
        shortcut: 'Ctrl B',
        run: () => void updateSettings({ sidebarCollapsed: !getState().settings?.sidebarCollapsed }),
      },
      ...(hasChanges
        ? [{ id: 'a-changes', section: 'Actions', label: 'Show changed files', icon: FileDiff, run: () => setState({ changesOpen: true }) } as Item]
        : []),
      { id: 't-light', section: 'Theme', label: 'Use light theme', icon: Sun, run: () => void updateSettings({ theme: 'light' }) },
      { id: 't-dark', section: 'Theme', label: 'Use dark theme', icon: Moon, run: () => void updateSettings({ theme: 'dark' }) },
      { id: 't-system', section: 'Theme', label: 'Match system theme', icon: Monitor, run: () => void updateSettings({ theme: 'system' }) },
    ];
    const proj: Item[] = projects.map((p) => ({
      id: 'p-' + p.id,
      section: 'Projects',
      label: p.name,
      detail: p.path,
      icon: Folder,
      run: () => newChat(p.id),
    }));
    const pname = (id: string | null) => projects.find((p) => p.id === id)?.name;
    if (!q.trim()) {
      const recent: Item[] = conversations
        .filter((c) => c.id !== currentId)
        .slice(0, 6)
        .map((c) => ({ id: 'c-' + c.id, section: 'Recent chats', label: c.title, detail: pname(c.projectId), icon: MessageSquare, run: () => void openConversation(c.id) }));
      return [...recent, ...actions.filter((a) => a.section === 'Actions'), ...proj.slice(0, 5)];
    }
    const chatItems: Item[] = hits.map((h) => ({
      id: 'c-' + h.conversationId,
      section: 'Chats',
      label: h.title,
      detail: h.snippet || pname(conversations.find((c) => c.id === h.conversationId)?.projectId ?? null),
      icon: MessageSquare,
      run: () => void openConversation(h.conversationId),
    }));
    return [...actions.filter((a) => matches(q, a.label, a.section)), ...proj.filter((p) => matches(q, p.label, p.detail)), ...chatItems];
  }, [q, hits, conversations, projects, currentId, settings?.sidebarCollapsed, hasChanges]);

  useEffect(() => setSel((s) => Math.min(s, Math.max(0, items.length - 1))), [items.length]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    close();
    it.run();
  };

  let lastSection = '';
  return (
    <Dialog open={open} onClose={close} label="Command palette" className="mt-[-18vh] w-[min(600px,92vw)] overflow-hidden rounded-xl" initialFocus="input">
      <div className="flex h-12 items-center gap-3 border-b border-line px-4">
        <Search size={16} className="shrink-0 text-faint" />
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(items.length - 1, s + 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
            else if (e.key === 'Enter') (e.preventDefault(), run(items[sel]));
          }}
          placeholder="Search chats, projects and commands"
          aria-label="Search chats, projects and commands"
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={items[sel] ? `pal-${items[sel].id}` : undefined}
          className="h-full min-w-0 flex-1 bg-transparent text-base outline-none focus-visible:outline-none"
        />
        <Kbd>Esc</Kbd>
      </div>
      <div ref={listRef} id="palette-list" role="listbox" className="scroll-thin max-h-[min(420px,56vh)] overflow-y-auto p-1.5">
        {items.length === 0 && (
          <div className="mascot-host flex flex-col items-center gap-2 px-3 py-8 text-center text-sm text-muted">
            <Mascot state="curious" size={36} animated interactive />
            <p>Nothing matches “{q}”.</p>
          </div>
        )}
        {items.map((it, i) => {
          const head = it.section !== lastSection ? it.section : null;
          lastSection = it.section;
          const Icon = it.icon;
          return (
            <div key={it.id}>
              {head && <div className="px-2.5 pb-1 pt-2.5 text-xs font-medium text-faint first:pt-1">{head}</div>}
              <button
                type="button"
                role="option"
                id={`pal-${it.id}`}
                data-idx={i}
                aria-selected={i === sel}
                tabIndex={-1}
                onMouseMove={() => i !== sel && setSel(i)}
                onClick={() => run(it)}
                className={cx('flex min-h-9 w-full items-center gap-3 rounded-md px-2.5 py-1.5 text-left', i === sel && 'bg-selected')}
              >
                <Icon size={15} className={cx('shrink-0', i === sel ? 'text-fg' : 'text-muted')} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-fg">{it.label}</span>
                  {it.detail && <span className="block truncate text-xs text-muted">{it.detail}</span>}
                </span>
                {it.shortcut && (
                  <span className="flex shrink-0 gap-1">
                    {it.shortcut.split(' ').map((k) => (
                      <Kbd key={k}>{k}</Kbd>
                    ))}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
