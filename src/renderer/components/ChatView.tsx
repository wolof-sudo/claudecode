import { ArrowDown, Folder, FolderPlus, KeyRound, MessageSquare, Upload } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { addProject, newChat, openSettings, send, stop, useStore } from '../store';
import { Composer } from './Composer';
import { AssistantMessage, UserMessage } from './Message';
import { PermissionCard } from './PermissionCard';
import { GreetingMascot, TurnReaction } from './mascot/MascotParts';
import { Button, cx, useDelayed } from './ui';

function TranscriptSkeleton() {
  return (
    <div className="fade-in mx-auto max-w-[740px] space-y-8 px-6 pt-6" aria-label="Loading chat" aria-busy>
      <div className="ml-auto h-10 w-[46%] rounded-lg skeleton" />
      <div className="space-y-2.5">
        <div className="h-3.5 w-[88%] skeleton" />
        <div className="h-3.5 w-[94%] skeleton" />
        <div className="h-3.5 w-[61%] skeleton" />
      </div>
      <div className="ml-auto h-10 w-[32%] rounded-lg skeleton" />
      <div className="space-y-2.5">
        <div className="h-3.5 w-[80%] skeleton" />
        <div className="h-3.5 w-[42%] skeleton" />
      </div>
    </div>
  );
}

export function ChatView() {
  const currentId = useStore((s) => s.currentId);
  const conv = useStore((s) => s.conversations.find((c) => c.id === s.currentId));
  const conversations = useStore((s) => s.conversations);
  const draftProjectId = useStore((s) => s.draftProjectId);
  const projects = useStore((s) => s.projects);
  const messagesRaw = useStore((s) => (s.currentId ? s.messages[s.currentId] : undefined));
  const live = useStore((s) => (s.currentId ? s.live[s.currentId] : undefined));
  const running = useStore((s) => (s.currentId ? !!s.running[s.currentId] : false));
  const permissionsAll = useStore((s) => s.permissions);
  const auth = useStore((s) => s.auth);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const dragDepth = useRef(0);

  const projectId = conv ? conv.projectId : draftProjectId;
  const project = projects.find((p) => p.id === projectId) ?? null;
  const messages = useMemo(() => [...(messagesRaw ?? [])].sort((a, b) => a.createdAt - b.createdAt), [messagesRaw]);
  const permissions = permissionsAll.filter((p) => p.conversationId === currentId);
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const loading = !!currentId && messagesRaw === undefined;
  const showSkeleton = useDelayed(loading, 250);

  useEffect(() => {
    stick.current = true;
    setAtBottom(true);
    setAttachments([]);
  }, [currentId]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && running && currentId && permissions.length === 0 && !e.defaultPrevented) void stop(currentId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, currentId, permissions.length]);

  const disabledReason = auth && !auth.loggedIn ? 'Connect your Claude account in Settings to start' : null;

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const paths = [...e.dataTransfer.files].map((f) => api.files.pathFor(f)).filter(Boolean);
    if (paths.length) setAttachments((a) => [...new Set([...a, ...paths])].slice(0, 20));
  };

  const composer = (
    <Composer
      onSend={(t, a) => {
        stick.current = true;
        void send(t, a);
      }}
      running={running}
      onStop={() => currentId && void stop(currentId)}
      projectName={project?.name ?? null}
      attachments={attachments}
      setAttachments={setAttachments}
      autoFocusKey={`${currentId}-${draftProjectId}`}
      disabledReason={disabledReason}
    />
  );

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="dropzone fade-in pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-[1.5px] border-transparent">
          <div className="flex flex-col items-center gap-2 text-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
              <Upload size={18} />
            </span>
            <span className="text-base font-medium text-fg">Drop to attach</span>
            <span className="text-xs text-muted">PDFs, images, text and code files. Up to 20 at once.</span>
          </div>
        </div>
      )}

      {!currentId ? (
        <div className="scroll-thin flex flex-1 flex-col overflow-y-auto">
          <div className="m-auto flex w-full flex-col items-center py-10">
            <div className="enter mb-8 flex w-full max-w-[780px] flex-col items-start px-6 max-[900px]:px-4">
              <GreetingMascot
                projectName={project?.name ?? null}
                freshProject={!!project && !conversations.some((c) => c.projectId === project.id)}
                loggedIn={auth?.loggedIn ?? true}
              />
              <h2 className="mt-5 font-display text-2xl font-semibold tracking-[-0.022em] text-fg max-[900px]:text-xl">
                {project ? `What should we build in ${project.name}?` : 'What are we making today?'}
              </h2>
              <p className="mt-2 max-w-[560px] text-base text-muted">
                {project
                  ? 'Claude reads, edits and runs code in this folder. You approve the sensitive steps.'
                  : 'Ask, write or think something through. Open a project folder when you want Claude to work on code.'}
              </p>
            </div>
            {auth && !auth.loggedIn && (
              <div className="enter mx-auto mb-3 w-full max-w-[780px] px-5 max-[900px]:px-3">
                <div className="flex items-center gap-3 rounded-lg bg-accent-soft px-4 py-3">
                  <KeyRound size={16} className="shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 text-sm text-fg">Connect a Claude subscription or an API key to start.</span>
                  <Button variant="primary" size="sm" onClick={() => openSettings('account')}>
                    Connect
                  </Button>
                </div>
              </div>
            )}
            <div className="w-full">{composer}</div>
            <div className="mx-auto mt-2 flex w-full max-w-[780px] flex-wrap items-center gap-1.5 px-5 max-[900px]:px-3">
              <span className="mr-1 text-xs text-faint">Work in</span>
              <Chip active={!project} onClick={() => newChat(null)} icon={<MessageSquare size={13} />}>
                Just chat
              </Chip>
              {projects.slice(0, 5).map((p) => (
                <Chip key={p.id} active={project?.id === p.id} onClick={() => newChat(p.id)} icon={<Folder size={13} />} tip={p.path}>
                  {p.name}
                </Chip>
              ))}
              <Chip onClick={() => void addProject()} icon={<FolderPlus size={13} />}>
                Open folder…
              </Chip>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div
            ref={scroller}
            className="scroll-thin min-h-0 flex-1 overflow-y-auto"
            onScroll={(e) => {
              const el = e.currentTarget;
              const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              stick.current = bottom;
              if (bottom !== atBottom) setAtBottom(bottom);
            }}
          >
            {loading ? (
              showSkeleton && <TranscriptSkeleton />
            ) : (
              <div className="mx-auto max-w-[740px] px-6 pb-10 pt-6 max-[900px]:px-4">
                {messages.map((m, i) =>
                  m.role === 'user' ? (
                    <UserMessage key={m.id} message={m} canEdit={!running} canRestore={!running && !!conv?.projectId && !!m.sdkUuid} onEdit={(text) => void send(text, (m.attachments ?? []).map((a) => a.path), m.id)} />
                  ) : (
                    <AssistantMessage
                      key={m.id}
                      blocks={m.blocks}
                      live={false}
                      error={m.error}
                      meta={m.meta}
                      onRegenerate={
                        !running && m.id === lastAssistantId && lastUserIdx >= 0 && lastUserIdx < i
                          ? () => {
                              const u = messages[lastUserIdx];
                              const text = u.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
                              void send(text, (u.attachments ?? []).map((a) => a.path), u.id);
                            }
                          : undefined
                      }
                    />
                  ),
                )}
                {live && <AssistantMessage blocks={live.blocks} live />}
                {permissions.map((p, i) => (
                  <PermissionCard key={p.requestId} r={p} active={i === 0} />
                ))}
                <TurnReaction conversationId={currentId} />
              </div>
            )}
          </div>
          <div className="relative shrink-0">
            <div className="pointer-events-none absolute inset-x-0 -top-8 h-8 bg-gradient-to-t from-bg to-transparent" />
            <button
              type="button"
              aria-label="Scroll to the latest message"
              tabIndex={atBottom ? -1 : 0}
              onClick={() => {
                const el = scroller.current;
                if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
              }}
              className={cx(
                'absolute -top-12 left-1/2 z-10 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full bg-overlay text-muted shadow-[var(--shadow-pop)] transition-[opacity,transform] duration-200 hover:text-fg',
                atBottom ? 'pointer-events-none translate-y-2 opacity-0' : 'opacity-100',
              )}
            >
              <ArrowDown size={15} />
            </button>
            {composer}
          </div>
        </>
      )}
    </div>
  );
}

function Chip({ children, icon, active, onClick, tip }: { children: React.ReactNode; icon: React.ReactNode; active?: boolean; onClick: () => void; tip?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-tip={tip}
      aria-pressed={active}
      className={cx(
        'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-[background-color,color,box-shadow] duration-100',
        active ? 'bg-raised text-fg shadow-[0_0_0_1px_var(--line-strong)]' : 'text-muted hover:bg-hover hover:text-fg',
      )}
    >
      {icon}
      <span className="max-w-[160px] truncate">{children}</span>
    </button>
  );
}
