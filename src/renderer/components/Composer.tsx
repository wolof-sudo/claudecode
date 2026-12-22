import { ArrowUp, Brain, Clock, FileText, Image as ImageIcon, Paperclip, ShieldCheck, Sparkles, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PermissionModeChoice, Project } from '../../shared/types';
import { api } from '../api';
import { EMPTY_DRAFT, effortFor } from '../lib/composer';
import { addAttachments, draftKey, errMsg, setChatMode, setDraft, toast, unqueue, updateSettings, useChatMode, useStore } from '../store';
import { useFileMenu } from './FileMenu';
import { useModelControls } from './Header';
import { Dropdown, IconButton, cx } from './ui';
import { useSlashMenu } from './extensions/SlashMenu';
import { ComposerMascot, notifyMascotSent } from './mascot/MascotParts';

const MODE_OPTIONS: { value: PermissionModeChoice; label: string; hint: string }[] = [
  { value: 'default', label: 'Ask before changes', hint: 'Claude asks before editing files or running commands.' },
  { value: 'acceptEdits', label: 'Auto-accept edits', hint: 'File edits in the project are applied without asking. Commands still ask.' },
  { value: 'plan', label: 'Plan only', hint: 'Claude explores and proposes a plan. Nothing changes until you approve it.' },
];

const IMG = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

export function AttachmentChip({ path, onRemove }: { path: string; onRemove?: () => void }) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : 'FILE';
  return (
    <span className="enter group/chip inline-flex h-9 max-w-[240px] items-center gap-2 rounded-md bg-hover py-1 pl-1.5 pr-1.5" title={path}>
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-raised text-muted shadow-[0_0_0_1px_var(--line)]">
        {IMG.test(name) ? <ImageIcon size={13} /> : <FileText size={13} />}
      </span>
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-xs font-medium text-fg">{name}</span>
        <span className="block text-2xs text-faint">{ext}</span>
      </span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className="ml-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-xs text-muted transition-colors hover:bg-press hover:text-fg"
        >
          <X size={12} />
        </button>
      )}
    </span>
  );
}

export function Composer({
  onSend,
  running,
  onStop,
  project,
  autoFocusKey,
  disabledReason,
}: {
  onSend: (text: string, attachments: string[]) => void;
  running: boolean;
  onStop: () => void;
  project: Project | null;
  autoFocusKey: string;
  disabledReason: string | null;
}) {
  const auth = useStore((s) => s.auth);
  const { settings, modelOptions, effortOptions, effortSupported } = useModelControls();
  const models = useStore((s) => s.models);
  const mode = useChatMode();
  const key = useStore(draftKey);
  const { text, attachments } = useStore((s) => s.drafts[key]) ?? EMPTY_DRAFT;
  const queued = useStore((s) => (s.currentId ? s.queue[s.currentId] : undefined)) ?? [];
  const ta = useRef<HTMLTextAreaElement>(null);
  const setText = (t: string) => setDraft(key, { text: t });
  const slash = useSlashMenu(text, setText);
  const fileMenu = useFileMenu(project?.id ?? null, text, setText, ta);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  }, [text]);

  useEffect(() => {
    ta.current?.focus();
  }, [autoFocusKey]);

  // while Claude works, sending queues the message for after the turn
  const canSend = !disabledReason && (text.trim().length > 0 || attachments.length > 0);
  const submit = () => {
    if (!canSend) return;
    setDraft(key, EMPTY_DRAFT); // first: a message that cannot be sent is put back into the draft
    onSend(text.trim() || 'Please look at the attached file(s).', attachments);
    notifyMascotSent();
  };
  /** Screenshots and copied images have no path on disk; the main process stores them first. */
  const pasteFiles = async (files: File[]) => {
    try {
      const paths = await Promise.all(files.map(async (f) => api.files.pathFor(f) || api.files.savePasted(f.name || 'pasted-image.png', new Uint8Array(await f.arrayBuffer()))));
      addAttachments(key, paths);
    } catch (e) {
      toast(`Could not attach the pasted file: ${errMsg(e)}`);
    }
  };
  const sendHint = running ? `${settings?.sendWithEnter ? 'Enter' : 'Ctrl+Enter'} sends this when Claude is done` : settings?.sendWithEnter ? 'Enter sends, Shift+Enter adds a line' : 'Ctrl+Enter sends';

  return (
    <div className="mx-auto w-full max-w-[780px] px-5 pb-3 max-[900px]:px-3">
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) (e.preventDefault(), ta.current?.focus());
        }}
        className={cx(
          'relative rounded-xl bg-panel shadow-[var(--shadow-composer),0_0_0_1px_var(--line-strong)] transition-shadow duration-150',
          'focus-within:shadow-[var(--shadow-composer),0_0_0_1px_color-mix(in_srgb,var(--accent)_55%,transparent),0_0_0_4px_var(--accent-soft)]',
        )}
      >
        <ComposerMascot text={text} />
        {slash.menu ?? fileMenu.menu}
        {queued.length > 0 && (
          <ul aria-label="Waiting messages" className="border-b border-line px-3 py-2">
            {queued.map((q, i) => (
              <li key={i} className="flex h-7 items-center gap-2 text-xs text-muted">
                <Clock size={12} className="shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate">
                  {q.text}
                  {q.attachments.length > 0 && <span className="text-faint"> ({q.attachments.length === 1 ? '1 file' : `${q.attachments.length} files`})</span>}
                </span>
                <span className="shrink-0 text-2xs text-faint">{i === 0 ? 'Sent when Claude is done' : 'After that'}</span>
                {key !== 'new' && (
                  <IconButton label="Don’t send, edit again" size="sm" className="-mr-1.5" onClick={() => (unqueue(key, i), ta.current?.focus())}>
                    <X size={13} />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {attachments.map((p) => (
              <AttachmentChip key={p} path={p} onRemove={() => setDraft(key, { attachments: attachments.filter((x) => x !== p) })} />
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          value={text}
          onChange={(e) => (setText(e.target.value), fileMenu.onCaret())}
          onSelect={fileMenu.onCaret}
          onKeyDown={(e) => {
            if (slash.onKeyDown(e) || fileMenu.onKeyDown(e)) return;
            const sendKey = settings?.sendWithEnter ? e.key === 'Enter' && !e.shiftKey : e.key === 'Enter' && (e.ctrlKey || e.metaKey);
            if (sendKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            // Word and Excel put a picture of the copied text next to the text: the text is meant
            if (!files.length || e.clipboardData.getData('text/plain')) return;
            e.preventDefault();
            void pasteFiles(files);
          }}
          placeholder={disabledReason ?? (project ? `Describe a change in ${project.name}…` : 'Ask anything…')}
          rows={1}
          aria-label="Message"
          aria-describedby="composer-hint"
          className="block max-h-80 w-full resize-none bg-transparent px-4 pb-1.5 pt-3.5 text-read leading-relaxed text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
        />
        <div className="flex items-center gap-0.5 px-2 pb-2">
          <IconButton
            label="Attach files"
            onClick={async () => {
              const picked = await api.files.pick();
              if (picked.length) addAttachments(key, picked);
            }}
          >
            <Paperclip size={16} />
          </IconButton>
          {project && settings && (
            <Dropdown
              label="Permission mode"
              up
              icon={<ShieldCheck size={14} />}
              value={mode}
              options={MODE_OPTIONS}
              heading="When Claude wants to change things"
              onChange={(v) => void setChatMode(v)}
            />
          )}
          <div className="flex-1" />
          {settings && auth?.loggedIn && (
            <>
              <Dropdown
                label="Model"
                shrink
                align="right"
                up
                icon={<Sparkles size={13} />}
                value={settings.model ?? ''}
                options={modelOptions}
                heading="Model"
                onChange={(v) => updateSettings({ model: v || null })}
              />
              {effortSupported && (
                <Dropdown
                  label="Thinking effort"
                  align="right"
                  up
                  icon={<Brain size={13} />}
                  value={effortFor(models, settings.model, settings.effort)}
                  options={effortOptions}
                  heading="Thinking effort"
                  onChange={(v) => updateSettings({ effort: v })}
                />
              )}
            </>
          )}
          <div className="ml-1.5 flex shrink-0 items-center gap-1.5">
            {running && (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop"
                data-tip="Stop (Esc)"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-fg text-bg transition-[opacity,transform] duration-100 hover:opacity-85 active:scale-95"
              >
                <Square size={11} fill="currentColor" strokeWidth={0} />
              </button>
            )}
            {(!running || canSend) && (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label={running ? 'Send when Claude is done' : 'Send'}
                data-tip={running ? 'Send when Claude is done' : settings?.sendWithEnter ? 'Send (Enter)' : 'Send (Ctrl+Enter)'}
                className={cx(
                  'inline-flex h-8 w-8 items-center justify-center rounded-md transition-[background-color,color,transform,box-shadow] duration-150 active:scale-95',
                  canSend
                    ? 'bg-accent text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.14)] hover:bg-accent-hover'
                    : 'bg-hover text-faint',
                )}
              >
                <ArrowUp size={16} strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
      </div>
      <p id="composer-hint" className="mt-2 text-center text-2xs text-faint max-[900px]:hidden">
        {running ? `${sendHint}.` : `${sendHint}${project ? ', @ mentions a file' : ''}. Claude can make mistakes, so check its work.`}
      </p>
    </div>
  );
}
