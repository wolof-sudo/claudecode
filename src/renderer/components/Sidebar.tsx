import {
  ChevronRight,
  Folder,
  FolderPlus,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Search,
  Settings,
  Star,
  StarOff,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Project, SearchHit } from '../../shared/types';
import { api } from '../api';
import {
  addProject,
  deleteConversation,
  newChat,
  openConversation,
  openSettings,
  renameConversation,
  setStarred,
  updateSettings,
  useStore,
} from '../store';
import { IconButton, cx } from './ui';

function ConvRow({ c, active, running, showProject }: { c: Conversation; active: boolean; running: boolean; showProject?: string }) {
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(c.title);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menu]);

  if (renaming) {
    return (
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => {
          setRenaming(false);
          if (title.trim() && title !== c.title) void renameConversation(c.id, title.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setTitle(c.title);
            setRenaming(false);
          }
        }}
        className="mx-1 w-[calc(100%-8px)] rounded-lg border border-line-strong bg-panel px-2 py-1.5 text-[13.5px] outline-none"
      />
    );
  }
  return (
    <div ref={ref} className="group relative">
      <button
        type="button"
        onClick={() => void openConversation(c.id)}
        className={cx(
          'flex w-full items-center gap-2 rounded-lg px-2.5 py-[7px] text-left text-[13.5px] transition-colors',
          active ? 'bg-hover text-fg' : 'text-fg/85 hover:bg-hover',
        )}
      >
        {running && <Loader2 size={13} className="shrink-0 animate-spin text-accent" />}
        <span className="min-w-0 flex-1 truncate">{c.title}</span>
        {showProject && <span className="max-w-[70px] shrink-0 truncate text-[11.5px] text-faint group-hover:hidden">{showProject}</span>}
      </button>
      <button
        type="button"
        aria-label="Conversation options"
        onClick={() => setMenu((m) => !m)}
        className={cx(
          'absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted hover:bg-hover hover:text-fg',
          menu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
        )}
      >
        <MoreHorizontal size={15} />
      </button>
      {menu && (
        <div className="fade-in absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-line bg-raised p-1 shadow-[0_8px_30px_rgba(0,0,0,0.14)]">
          <MenuItem icon={c.starred ? <StarOff size={14} /> : <Star size={14} />} onClick={() => (setMenu(false), void setStarred(c.id, !c.starred))}>
            {c.starred ? 'Unstar' : 'Star'}
          </MenuItem>
          <MenuItem icon={<Pencil size={14} />} onClick={() => (setMenu(false), setRenaming(true))}>
            Rename
          </MenuItem>
          <MenuItem
            icon={<Trash2 size={14} />}
            danger
            onClick={() => {
              setMenu(false);
              if (confirm(`Delete “${c.title}”? This cannot be undone.`)) void deleteConversation(c.id);
            }}
          >
            Delete
          </MenuItem>
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon, children, onClick, danger }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-hover', danger ? 'text-bad' : 'text-fg')}
    >
      {icon}
      {children}
    </button>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mt-4">
      <div className="mb-1 flex h-6 items-center justify-between px-2.5">
        <span className="text-[12px] font-medium text-faint">{title}</span>
        {action}
      </div>
      {children}
    </div>
  );
}

function ProjectRow({ p, convs }: { p: Project; convs: Conversation[] }) {
  const currentId = useStore((s) => s.currentId);
  const running = useStore((s) => s.running);
  const draft = useStore((s) => s.draftProjectId);
  const hasActive = convs.some((c) => c.id === currentId);
  const [open, setOpen] = useState(hasActive);
  useEffect(() => {
    if (hasActive) setOpen(true);
  }, [hasActive]);
  return (
    <div>
      <div className="group flex items-center">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={open ? 'Collapse project' : 'Expand project'}
          className="rounded-md p-1 text-faint hover:text-fg"
        >
          <ChevronRight size={13} className={cx('transition', open && 'rotate-90')} />
        </button>
        <button
          type="button"
          onClick={() => newChat(p.id)}
          title={`${p.path}\nClick to start a new chat in this project`}
          className={cx(
            'flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 py-[7px] text-left text-[13.5px] hover:bg-hover',
            !currentId && draft === p.id && 'bg-hover',
          )}
        >
          <Folder size={14} className="shrink-0 text-muted" />
          <span className="truncate">{p.name}</span>
          <Plus size={14} className="ml-auto shrink-0 text-muted opacity-0 group-hover:opacity-100" />
        </button>
      </div>
      {open && (
        <div className="ml-4 border-l border-line pl-1">
          {convs.length === 0 && <p className="px-2.5 py-1 text-[12.5px] text-faint">No chats yet</p>}
          {convs.map((c) => (
            <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  const settings = useStore((s) => s.settings);
  const conversations = useStore((s) => s.conversations);
  const projects = useStore((s) => s.projects);
  const currentId = useStore((s) => s.currentId);
  const running = useStore((s) => s.running);
  const auth = useStore((s) => s.auth);
  const account = useStore((s) => s.account);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!q.trim()) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => void api.conversations.search(q.trim()).then(setHits), 160);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (settings?.sidebarCollapsed) void updateSettings({ sidebarCollapsed: false });
        setTimeout(() => searchRef.current?.focus(), 30);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settings?.sidebarCollapsed]);

  const byProject = useMemo(() => {
    const m = new Map<string, Conversation[]>();
    for (const c of conversations) if (c.projectId) m.set(c.projectId, [...(m.get(c.projectId) ?? []), c]);
    return m;
  }, [conversations]);
  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.name;
  const starred = conversations.filter((c) => c.starred);
  const recents = conversations.filter((c) => !c.starred).slice(0, 60);
  const collapsed = settings?.sidebarCollapsed;
  const mac = window.atelier.platform === 'darwin';

  if (collapsed) {
    return (
      <aside className="drag flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line bg-sidebar pb-3" style={{ paddingTop: mac ? 40 : 8 }}>
        <IconButton label="Open sidebar" onClick={() => updateSettings({ sidebarCollapsed: false })}>
          <PanelLeftOpen size={18} />
        </IconButton>
        <IconButton label="New chat (Ctrl+N)" onClick={() => newChat(null)}>
          <Plus size={18} />
        </IconButton>
        <IconButton label="Search (Ctrl+K)" onClick={() => (updateSettings({ sidebarCollapsed: false }), setTimeout(() => searchRef.current?.focus(), 50))}>
          <Search size={17} />
        </IconButton>
        <div className="flex-1" />
        <IconButton label="Settings" onClick={() => openSettings()}>
          <Settings size={17} />
        </IconButton>
      </aside>
    );
  }

  return (
    <aside className="flex w-[268px] shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="drag flex h-11 shrink-0 items-center gap-1 px-2" style={{ paddingLeft: mac ? 76 : 10 }}>
        <span className="font-serif text-[17px] tracking-tight text-fg">Atelier</span>
        <div className="flex-1" />
        <IconButton label="Close sidebar" onClick={() => updateSettings({ sidebarCollapsed: true })}>
          <PanelLeftClose size={17} />
        </IconButton>
      </div>

      <div className="px-2">
        <button
          type="button"
          onClick={() => newChat(null)}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13.5px] font-medium text-fg hover:bg-hover"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-fg">
            <Plus size={15} strokeWidth={2.4} />
          </span>
          New chat
        </button>
        <div className="relative mt-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <input
            ref={searchRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQ('')}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-8 w-full rounded-lg bg-transparent pl-8 pr-7 text-[13px] placeholder:text-faint hover:bg-hover focus:bg-panel focus:outline-none focus-visible:outline-none focus:ring-1 focus:ring-line-strong"
          />
          {q && (
            <button type="button" aria-label="Clear search" onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-faint hover:text-fg">
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <nav className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {hits ? (
          <Section title={hits.length ? 'Results' : 'No matches'}>
            {hits.map((h) => (
              <button
                key={h.conversationId}
                type="button"
                onClick={() => {
                  void openConversation(h.conversationId);
                  setQ('');
                }}
                className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-hover"
              >
                <span className="block truncate text-[13.5px]">{h.title}</span>
                {h.snippet && <span className="mt-0.5 line-clamp-2 block text-[12px] text-muted">{h.snippet}</span>}
              </button>
            ))}
          </Section>
        ) : (
          <>
            {starred.length > 0 && (
              <Section title="Starred">
                {starred.map((c) => (
                  <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} showProject={projectName(c.projectId)} />
                ))}
              </Section>
            )}
            <Section
              title="Projects"
              action={
                <button type="button" onClick={() => void addProject()} aria-label="Open a project folder" title="Open a project folder" className="rounded-md p-0.5 text-faint hover:bg-hover hover:text-fg">
                  <FolderPlus size={14} />
                </button>
              }
            >
              {projects.length === 0 && (
                <button type="button" onClick={() => void addProject()} className="w-full rounded-lg px-2.5 py-1.5 text-left text-[13px] text-muted hover:bg-hover">
                  Open a folder to start coding…
                </button>
              )}
              {projects.map((p) => (
                <ProjectRow key={p.id} p={p} convs={byProject.get(p.id) ?? []} />
              ))}
            </Section>
            <Section title="Recents">
              {recents.length === 0 && <p className="px-2.5 text-[12.5px] text-faint">Your chats will show up here.</p>}
              {recents.map((c) => (
                <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} showProject={projectName(c.projectId)} />
              ))}
            </Section>
          </>
        )}
      </nav>

      <button
        type="button"
        onClick={() => openSettings(auth?.loggedIn ? 'general' : 'account')}
        className="flex items-center gap-2.5 border-t border-line px-3 py-3 text-left hover:bg-hover"
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--fg)_12%,transparent)] text-[12px] font-semibold">
          {String(account?.email ?? auth?.email ?? '?').charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px]">{String(account?.email ?? auth?.email ?? (auth?.loggedIn ? 'Connected' : 'Not connected'))}</span>
          <span className="block truncate text-[11.5px] text-muted">
            {auth?.loggedIn
              ? auth.mode === 'apiKey'
                ? 'API key · usage billed by Anthropic Console'
                : `Claude ${String(account?.subscriptionType ?? auth.subscriptionType ?? 'subscription')}`
              : 'Connect your account'}
          </span>
        </span>
        <Settings size={16} className="shrink-0 text-muted" />
      </button>
    </aside>
  );
}
