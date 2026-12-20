import { FolderPlus, MessageSquare, Folder, Upload, KeyRound } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { addProject, newChat, openSettings, send, stop, useStore } from '../store';
import { Composer } from './Composer';
import { AssistantMessage, UserMessage } from './Message';
import { PermissionCard } from './PermissionCard';
import { Button, cx } from './ui';

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Working late?' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export function ChatView() {
  const currentId = useStore((s) => s.currentId);
  const conv = useStore((s) => s.conversations.find((c) => c.id === s.currentId));
  const draftProjectId = useStore((s) => s.draftProjectId);
  const projects = useStore((s) => s.projects);
  const messagesRaw = useStore((s) => (s.currentId ? s.messages[s.currentId] : undefined));
  const live = useStore((s) => (s.currentId ? s.live[s.currentId] : undefined));
  const running = useStore((s) => (s.currentId ? !!s.running[s.currentId] : false));
  const permissionsAll = useStore((s) => s.permissions);
  const auth = useStore((s) => s.auth);
  const [attachments, setAttachments] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const projectId = conv ? conv.projectId : draftProjectId;
  const project = projects.find((p) => p.id === projectId) ?? null;
  const messages = useMemo(() => [...(messagesRaw ?? [])].sort((a, b) => a.createdAt - b.createdAt), [messagesRaw]);
  const permissions = permissionsAll.filter((p) => p.conversationId === currentId);
  const lastUserIdx = messages.map((m) => m.role).lastIndexOf('user');
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  useEffect(() => {
    stick.current = true;
    setAttachments([]);
  }, [currentId]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && running && currentId && permissions.length === 0) void stop(currentId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running, currentId, permissions.length]);

  const disabledReason = auth && !auth.loggedIn ? 'Connect your Claude account in Settings to start' : null;

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const paths = [...e.dataTransfer.files].map((f) => api.files.pathFor(f)).filter(Boolean);
    if (paths.length) setAttachments((a) => [...new Set([...a, ...paths])].slice(0, 20));
  };

  const composer = (
    <Composer
      onSend={(t, a) => void send(t, a)}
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
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-accent bg-[color-mix(in_srgb,var(--bg)_85%,transparent)]">
          <div className="flex items-center gap-2 text-[14px] text-fg">
            <Upload size={18} /> Drop files to attach
          </div>
        </div>
      )}

      {!currentId ? (
        <div className="flex flex-1 flex-col items-center justify-center pb-16">
          <h2 className="mb-2 text-center font-serif text-[34px] font-normal tracking-tight text-fg">
            {project ? `What should we build in ${project.name}?` : greeting()}
          </h2>
          <p className="mb-7 text-center text-[14px] text-muted">
            {project ? 'Claude can read, edit and run code in this folder. You approve sensitive steps.' : 'Ask anything, or open a project folder to code with Claude.'}
          </p>
          {auth && !auth.loggedIn && (
            <div className="mb-6 flex items-center gap-3 rounded-xl border border-line-strong bg-raised px-4 py-3">
              <KeyRound size={17} className="text-accent" />
              <span className="text-[13.5px]">Connect your Claude account to start.</span>
              <Button variant="primary" onClick={() => openSettings('account')}>
                Connect
              </Button>
            </div>
          )}
          <div className="w-full">{composer}</div>
          <div className="mt-1 flex max-w-[760px] flex-wrap justify-center gap-2 px-4">
            <Chip active={!project} onClick={() => newChat(null)} icon={<MessageSquare size={14} />}>
              Just chat
            </Chip>
            {projects.slice(0, 5).map((p) => (
              <Chip key={p.id} active={project?.id === p.id} onClick={() => newChat(p.id)} icon={<Folder size={14} />} title={p.path}>
                {p.name}
              </Chip>
            ))}
            <Chip onClick={() => void addProject()} icon={<FolderPlus size={14} />}>
              Open folder…
            </Chip>
          </div>
        </div>
      ) : (
        <>
          <div ref={scroller} className="scroll-thin min-h-0 flex-1 overflow-y-auto" onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}>
            <div className="mx-auto max-w-[760px] space-y-5 px-6 pb-6 pt-4">
              {messages.map((m, i) =>
                m.role === 'user' ? (
                  <UserMessage key={m.id} message={m} canEdit={!running} onEdit={(text) => void send(text, (m.attachments ?? []).map((a) => a.path), m.id)} />
                ) : (
                  <AssistantMessage
                    key={m.id}
                    blocks={m.blocks}
                    live={false}
                    error={m.error}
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
            </div>
          </div>
          <div className={cx('shrink-0 bg-gradient-to-t from-bg from-70% to-transparent pt-2')}>{composer}</div>
        </>
      )}
    </div>
  );
}

function Chip({ children, icon, active, onClick, title }: { children: React.ReactNode; icon: React.ReactNode; active?: boolean; onClick: () => void; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={cx(
        'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors',
        active ? 'border-line-strong bg-raised text-fg' : 'border-line text-muted hover:bg-hover hover:text-fg',
      )}
    >
      {icon}
      <span className="max-w-[160px] truncate">{children}</span>
    </button>
  );
}
