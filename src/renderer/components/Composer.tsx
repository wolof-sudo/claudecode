import { ArrowUp, FolderOpen, Paperclip, ShieldCheck, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PermissionModeChoice } from '../../shared/types';
import { api } from '../api';
import { updateSettings, useStore } from '../store';
import { Dropdown, IconButton, cx } from './ui';

const MODE_OPTIONS: { value: PermissionModeChoice; label: string; hint: string }[] = [
  { value: 'default', label: 'Ask before changes', hint: 'Claude asks before editing files or running commands.' },
  { value: 'acceptEdits', label: 'Auto-accept edits', hint: 'File edits in the project are applied without asking. Commands still ask.' },
  { value: 'plan', label: 'Plan only', hint: 'Claude explores and proposes a plan. Nothing is changed until you approve.' },
];

export function Composer({
  onSend,
  running,
  onStop,
  projectName,
  attachments,
  setAttachments,
  autoFocusKey,
  disabledReason,
}: {
  onSend: (text: string, attachments: string[]) => void;
  running: boolean;
  onStop: () => void;
  projectName: string | null;
  attachments: string[];
  setAttachments: (a: string[]) => void;
  autoFocusKey: string;
  disabledReason: string | null;
}) {
  const settings = useStore((s) => s.settings);
  const [text, setText] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = Math.min(el.scrollHeight, 320) + 'px';
  }, [text]);

  useEffect(() => {
    ta.current?.focus();
  }, [autoFocusKey]);

  const canSend = !running && !disabledReason && (text.trim().length > 0 || attachments.length > 0);
  const submit = () => {
    if (!canSend) return;
    onSend(text.trim() || 'Please look at the attached file(s).', attachments);
    setText('');
    setAttachments([]);
  };

  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-4">
      <div
        className={cx(
          'rounded-2xl border bg-panel shadow-[0_2px_16px_rgba(0,0,0,0.05)] transition-colors',
          'border-line-strong focus-within:border-[color-mix(in_srgb,var(--fg)_30%,transparent)]',
        )}
      >
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-3">
            {attachments.map((p) => (
              <span key={p} className="inline-flex max-w-[260px] items-center gap-1.5 rounded-lg border border-line bg-bg py-1 pl-2 pr-1 text-[12.5px]">
                <Paperclip size={12} className="shrink-0 text-muted" />
                <span className="truncate">{p.split(/[\\/]/).pop()}</span>
                <button
                  type="button"
                  aria-label="Remove attachment"
                  onClick={() => setAttachments(attachments.filter((x) => x !== p))}
                  className="rounded p-0.5 text-muted hover:bg-hover hover:text-fg"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            const sendKey = settings?.sendWithEnter ? e.key === 'Enter' && !e.shiftKey : e.key === 'Enter' && (e.ctrlKey || e.metaKey);
            if (sendKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={disabledReason ?? (projectName ? `Ask Claude to work on ${projectName}…` : 'How can I help you today?')}
          rows={1}
          aria-label="Message"
          className="block max-h-80 w-full resize-none bg-transparent px-4 pb-2 pt-3.5 text-[15px] leading-relaxed placeholder:text-faint focus:outline-none focus-visible:outline-none"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <IconButton
            label="Attach files"
            onClick={async () => {
              const picked = await api.files.pick();
              if (picked.length) setAttachments([...new Set([...attachments, ...picked])].slice(0, 20));
            }}
          >
            <Paperclip size={17} />
          </IconButton>
          {projectName && (
            <>
              <span className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted" title="Claude works inside this folder">
                <FolderOpen size={14} />
                <span className="max-w-[160px] truncate">{projectName}</span>
              </span>
              {settings && (
                <Dropdown
                  label="Permission mode"
                  up
                  icon={<ShieldCheck size={14} />}
                  value={settings.permissionMode}
                  options={MODE_OPTIONS}
                  onChange={(v) => updateSettings({ permissionMode: v })}
                />
              )}
            </>
          )}
          <div className="ml-auto">
            {running ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop"
                title="Stop (Esc)"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-fg text-bg transition-opacity hover:opacity-85"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSend}
                aria-label="Send"
                title={settings?.sendWithEnter ? 'Send (Enter)' : 'Send (Ctrl+Enter)'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-30"
              >
                <ArrowUp size={17} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </div>
      <p className="mt-2 text-center text-[11.5px] text-faint">Claude can make mistakes. Review changes before you rely on them.</p>
    </div>
  );
}
