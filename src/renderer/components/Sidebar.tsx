import { ChevronRight, Folder, FolderOpen, FolderPlus, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, Settings, Star, StarOff, Trash2, UserRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conversation, Project } from '../../shared/types';
import {
  addProject,
  askConfirm,
  deleteConversation,
  newChat,
  openConversation,
  openPalette,
  openSettings,
  renameConversation,
  setStarred,
  updateSettings,
  revealProject, useStore,
} from '../store';
import { SidebarMascot } from './mascot/MascotParts';
import { ContextMenu, IconButton, Kbd, Menu, MenuItem, MenuSeparator, StatusDot, cx } from './ui';

async function confirmDelete(c: Conversation) {
  const ok = await askConfirm({
    title: 'Delete this chat?',
    body: `“${c.title}” and its messages will be removed from Atelier. This cannot be undone.`,
    confirmLabel: 'Delete chat',
    danger: true,
  });
  if (ok) await deleteConversation(c.id);
}

function ConvActions({ c, onRename, close }: { c: Conversation; onRename: () => void; close: () => void }) {
  return (
    <>
      <MenuItem icon={c.starred ? <StarOff size={14} /> : <Star size={14} />} onClick={() => (close(), void setStarred(c.id, !c.starred))}>
        {c.starred ? 'Unstar' : 'Star'}
      </MenuItem>
      <MenuItem icon={<Pencil size={14} />} onClick={() => (close(), onRename())}>
        Rename
      </MenuItem>
      <MenuSeparator />
      <MenuItem icon={<Trash2 size={14} />} danger onClick={() => (close(), void confirmDelete(c))}>
        Delete
      </MenuItem>
    </>
  );
}

function ConvRow({ c, active, running, project }: { c: Conversation; active: boolean; running: boolean; project?: string }) {
  const [menu, setMenu] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(c.title);

  if (renaming) {
    return (
      <input
        autoFocus
        value={title}
        aria-label="Chat title"
        onFocus={(e) => e.currentTarget.select()}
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
        className="h-8 w-full rounded-md bg-panel px-2.5 text-sm shadow-[0_0_0_1px_var(--accent)] outline-none focus-visible:outline-none"
      />
    );
  }
  const startRename = () => {
    setTitle(c.title);
    setRenaming(true);
  };
  return (
    <div className="group relative">
      <button
        type="button"
        onClick={() => void openConversation(c.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtx({ x: e.clientX, y: e.clientY });
        }}
        aria-current={active ? 'page' : undefined}
        className={cx(
          'flex h-8 w-full items-center gap-2 rounded-md pl-2.5 pr-8 text-left text-sm transition-colors duration-100',
          active ? 'bg-selected font-medium text-fg' : 'text-fg/80 hover:bg-hover hover:text-fg',
        )}
      >
        {running && <StatusDot tone="accent" pulse />}
        <span className="min-w-0 flex-1 truncate">{c.title}</span>
        {project && (
          <span data-tip={`In ${project}`} className="flex shrink-0 text-faint transition-opacity group-focus-within:opacity-0 group-hover:opacity-0">
            <Folder size={12} />
          </span>
        )}
      </button>
      <button
        type="button"
        aria-label="Chat options"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
        className={cx(
          'absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted transition-opacity duration-100 hover:bg-press hover:text-fg',
          menu ? 'opacity-100' : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100',
        )}
      >
        <MoreHorizontal size={15} />
      </button>
      <Menu open={menu} onClose={() => setMenu(false)} label="Chat options" className="w-44">
        <ConvActions c={c} onRename={startRename} close={() => setMenu(false)} />
      </Menu>
      <ContextMenu at={ctx} onClose={() => setCtx(null)} label="Chat options">
        <MenuItem icon={<FolderOpen size={14} />} onClick={() => (setCtx(null), void openConversation(c.id))}>
          Open
        </MenuItem>
        <ConvActions c={c} onRename={startRename} close={() => setCtx(null)} />
      </ContextMenu>
    </div>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="mt-5 first:mt-2">
      <div className="mb-0.5 flex h-7 items-center justify-between pl-2.5 pr-1">
        <h2 className="text-xs font-medium text-faint">{title}</h2>
        {action}
      </div>
      <div className="space-y-px">{children}</div>
    </section>
  );
}

/** A long list starts short; `keep` is always visible. */
function ShortList<T>({ items, max, keep, children }: { items: T[]; max: number; keep?: (t: T) => boolean; children: (t: T) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  // two more are shown rather than hidden behind a button of the same size
  const short = !all && items.length > max + 2;
  const shown = short ? items.filter((t, i) => i < max || keep?.(t)) : items;
  return (
    <>
      {shown.map(children)}
      {shown.length < items.length && (
        <button type="button" onClick={() => setAll(true)} className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-sm text-faint hover:bg-hover hover:text-muted">
          Show {items.length - shown.length} more
        </button>
      )}
    </>
  );
}

function ProjectRow({ p, convs }: { p: Project; convs: Conversation[] }) {
  const currentId = useStore((s) => s.currentId);
  const running = useStore((s) => s.running);
  const draft = useStore((s) => s.draftProjectId);
  const hasActive = convs.some((c) => c.id === currentId);
  const [open, setOpen] = useState(hasActive);
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (hasActive) setOpen(true);
  }, [hasActive]);
  const anyRunning = convs.some((c) => running[c.id]);
  const isDraft = !currentId && draft === p.id;
  return (
    <div>
      <div className="group relative flex items-center">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtx({ x: e.clientX, y: e.clientY });
          }}
          aria-expanded={open}
          aria-label={`${p.name}, ${convs.length} ${convs.length === 1 ? 'chat' : 'chats'}`}
          className={cx(
            'flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md pl-1.5 pr-8 text-left text-sm transition-colors duration-100',
            isDraft ? 'bg-selected text-fg' : 'text-fg/85 hover:bg-hover hover:text-fg',
          )}
        >
          <ChevronRight size={13} data-open={open} className="chev shrink-0 text-faint" />
          <Folder size={14} className="shrink-0 text-muted" />
          <span className="truncate">{p.name}</span>
          {anyRunning && !open && <StatusDot tone="accent" pulse className="ml-auto" />}
        </button>
        <button
          type="button"
          onClick={() => newChat(p.id)}
          aria-label={`New chat in ${p.name}`}
          data-tip={`New chat in ${p.name}`}
          className="absolute right-1 flex h-6 w-6 items-center justify-center rounded-sm text-muted opacity-0 transition-opacity duration-100 hover:bg-press hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
        >
          <Plus size={14} />
        </button>
      </div>
      <div className="reveal" data-open={open}>
        <div>
          <div className="relative ml-[13px] space-y-px border-l border-line py-0.5 pl-2">
            {convs.length === 0 && (
              <button type="button" onClick={() => newChat(p.id)} className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-sm text-faint hover:bg-hover hover:text-muted">
                Start the first chat
              </button>
            )}
            <ShortList items={convs} max={10} keep={(c) => c.id === currentId || !!running[c.id]}>
              {(c) => <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} />}
            </ShortList>
          </div>
        </div>
      </div>
      <ContextMenu at={ctx} onClose={() => setCtx(null)} label="Project options">
        <MenuItem icon={<Plus size={14} />} onClick={() => (setCtx(null), newChat(p.id))}>
          New chat in {p.name}
        </MenuItem>
        <MenuItem icon={<FolderOpen size={14} />} onClick={() => (setCtx(null), void revealProject(p.id))}>
          Show in Explorer
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<Settings size={14} />} onClick={() => (setCtx(null), openSettings('projects'))}>
          Project settings
        </MenuItem>
      </ContextMenu>
    </div>
  );
}

function dayBucket(ts: number) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= start) return 'Today';
  if (ts >= start - 86400000) return 'Yesterday';
  if (ts >= start - 6 * 86400000) return 'Previous 7 days';
  if (ts >= start - 29 * 86400000) return 'Previous 30 days';
  return 'Older';
}

function NavButton({ icon, children, onClick, kbd, label }: { icon: React.ReactNode; children: React.ReactNode; onClick: () => void; kbd: string; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="group flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-fg/85 transition-colors duration-100 hover:bg-hover hover:text-fg active:bg-press"
    >
      <span className="flex w-4 justify-center text-muted group-hover:text-fg">{icon}</span>
      <span className="flex-1">{children}</span>
      <span className="flex gap-0.5 opacity-0 transition-opacity duration-100 group-hover:opacity-100">
        {kbd.split(' ').map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </span>
    </button>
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
  const navRef = useRef<HTMLElement>(null);
  const [scrolled, setScrolled] = useState(false);

  const byProject = useMemo(() => {
    const m = new Map<string, Conversation[]>();
    for (const c of conversations) if (c.projectId) m.set(c.projectId, [...(m.get(c.projectId) ?? []), c]);
    return m;
  }, [conversations]);
  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.name;
  const draftProject = useStore((s) => s.draftProjectId);
  const currentProject = currentId ? conversations.find((c) => c.id === currentId)?.projectId : draftProject;
  const starred = conversations.filter((c) => c.starred);
  const recentGroups = useMemo(() => {
    const groups: { label: string; items: Conversation[] }[] = [];
    for (const c of conversations.filter((x) => !x.starred).slice(0, 80)) {
      const label = dayBucket(c.updatedAt);
      const g = groups[groups.length - 1];
      if (g?.label === label) g.items.push(c);
      else groups.push({ label, items: [c] });
    }
    return groups;
  }, [conversations]);
  const collapsed = !!settings?.sidebarCollapsed;
  const mac = window.atelier.platform === 'darwin';
  const email = String(account?.email ?? auth?.email ?? '');

  return (
    <aside
      className={cx('sidebar drag relative flex shrink-0 flex-col overflow-hidden border-r border-line bg-chrome', collapsed ? 'w-[52px]' : 'w-[260px] max-[900px]:w-[232px]')}
      aria-label="Sidebar"
    >
      {collapsed ? (
        <div className="fade-in flex h-full flex-col items-center gap-1 pb-3" style={{ paddingTop: mac ? 40 : 6 }}>
          <span className="mb-1 mt-1.5 flex h-7 items-center">
            <SidebarMascot />
          </span>
          <IconButton label="Show sidebar (Ctrl+B)" onClick={() => updateSettings({ sidebarCollapsed: false })}>
            <PanelLeftOpen size={17} />
          </IconButton>
          <div className="my-1 h-px w-6 bg-line" />
          <IconButton label="New chat (Ctrl+N)" onClick={() => newChat(null)}>
            <Plus size={17} />
          </IconButton>
          <IconButton label="Search (Ctrl+K)" onClick={() => openPalette()}>
            <Search size={16} />
          </IconButton>
          <div className="flex-1" />
          <IconButton label="Settings (Ctrl+,)" onClick={() => openSettings()}>
            <Settings size={16} />
          </IconButton>
        </div>
      ) : (
        <div className="fade-in flex h-full min-w-[232px] flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 pr-1.5" style={{ paddingLeft: mac ? 78 : 14 }}>
            <SidebarMascot />
            <span className="font-display text-[15px] font-semibold tracking-[-0.015em] text-fg">Atelier</span>
            <div className="flex-1" />
            <IconButton label="Hide sidebar (Ctrl+B)" size="sm" onClick={() => updateSettings({ sidebarCollapsed: true })}>
              <PanelLeftClose size={16} />
            </IconButton>
          </div>

          <div className="no-drag space-y-px px-2 pb-1">
            <NavButton icon={<Plus size={15} />} onClick={() => newChat(null)} kbd="Ctrl N">
              New chat
            </NavButton>
            <NavButton icon={<Search size={14} />} onClick={() => openPalette()} kbd="Ctrl K" label="Search chats">
              Search
            </NavButton>
          </div>

          <nav
            ref={navRef}
            onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 2)}
            className={cx('scroll-thin no-drag min-h-0 flex-1 overflow-y-auto pb-3 pl-2 pr-0.5 transition-shadow', scrolled && 'shadow-[inset_0_1px_0_var(--line)]')}
          >
            {starred.length > 0 && (
              <Section title="Starred">
                {starred.map((c) => (
                  <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} project={projectName(c.projectId)} />
                ))}
              </Section>
            )}
            <Section
              title="Projects"
              action={
                <IconButton label="Open a project folder" size="sm" className="h-6 w-6" onClick={() => void addProject()}>
                  <FolderPlus size={14} />
                </IconButton>
              }
            >
              {projects.length === 0 && (
                <button
                  type="button"
                  onClick={() => void addProject()}
                  className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-muted transition-colors hover:bg-hover hover:text-fg"
                >
                  <FolderPlus size={14} className="mt-[3px] shrink-0" />
                  <span>
                    Open a folder
                    <span className="block text-xs text-faint">Claude can then read, edit and run code in it.</span>
                  </span>
                </button>
              )}
              <ShortList items={projects} max={8} keep={(p) => p.id === currentProject}>
                {(p) => <ProjectRow key={p.id} p={p} convs={byProject.get(p.id) ?? []} />}
              </ShortList>
            </Section>
            {recentGroups.length === 0 && (
              <Section title="Chats">
                <p className="px-2.5 py-1 text-sm text-faint">Your chats will appear here.</p>
                <button type="button" onClick={() => openSettings('import')} className="flex h-8 w-full items-center rounded-md px-2.5 text-left text-sm text-muted transition-colors hover:bg-hover hover:text-fg">
                  Import chats from claude.ai
                </button>
              </Section>
            )}
            {recentGroups.map((g) => (
              <Section key={g.label} title={g.label}>
                {g.items.map((c) => (
                  <ConvRow key={c.id} c={c} active={c.id === currentId} running={!!running[c.id]} project={projectName(c.projectId)} />
                ))}
              </Section>
            ))}
          </nav>

          <div className="no-drag border-t border-line p-2">
            <button
              type="button"
              onClick={() => openSettings(auth?.loggedIn ? 'general' : 'account')}
              aria-label="Account and settings"
              className="group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-100 hover:bg-hover active:bg-press"
            >
              <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--fg)_10%,transparent)] text-xs font-semibold text-fg">
                {email ? email.charAt(0).toUpperCase() : <UserRound size={14} className="text-muted" />}
                <StatusDot
                  tone={auth == null ? 'idle' : auth.loggedIn ? 'good' : 'bad'}
                  className="absolute -bottom-px -right-px h-[9px] w-[9px] shadow-[0_0_0_2px_var(--chrome)]"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-fg">{email || (auth?.loggedIn ? 'Connected' : 'Not connected')}</span>
                <span className="block truncate text-xs text-muted">
                  {auth?.loggedIn
                    ? auth.mode === 'apiKey'
                      ? 'API key'
                      : `Claude ${String(account?.subscriptionType ?? auth.subscriptionType ?? 'subscription')}`
                    : 'Connect your account'}
                </span>
              </span>
              <Settings size={15} className="shrink-0 text-muted transition-colors group-hover:text-fg" />
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
