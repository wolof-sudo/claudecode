// App-wide overlay hosts: confirmation dialog and toast.
import { CircleAlert } from 'lucide-react';
import { useRef } from 'react';
import { setState, useStore } from '../store';
import { Button, Dialog, usePresence } from './ui';

export function ConfirmHost() {
  const req = useStore((s) => s.confirm);
  const last = useRef(req);
  if (req) last.current = req;
  const r = req ?? last.current;
  const finish = (ok: boolean) => {
    req?.resolve(ok);
    setState({ confirm: null });
  };
  return (
    <Dialog open={!!req} onClose={() => finish(false)} label={r?.title ?? 'Confirm'} className="w-[min(420px,92vw)] rounded-xl p-5" initialFocus="[data-autofocus]">
      {r && (
        <>
          <div className="flex items-start gap-3">
            {r.danger && (
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bad-soft text-bad">
                <CircleAlert size={16} />
              </span>
            )}
            <div className="min-w-0">
              <h2 className="font-display text-lg font-semibold tracking-[-0.01em]">{r.title}</h2>
              {r.body && <p className="scroll-thin mt-1.5 max-h-[50vh] overflow-y-auto whitespace-pre-line break-words text-sm leading-relaxed text-muted">{r.body}</p>}
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => finish(false)} data-autofocus={r.danger ? '' : undefined}>
              Cancel
            </Button>
            <Button variant={r.danger ? 'danger-solid' : 'primary'} onClick={() => finish(true)} data-autofocus={r.danger ? undefined : ''}>
              {r.confirmLabel}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}

export function ToastHost() {
  const toast = useStore((s) => s.toast);
  const { mounted, state } = usePresence(!!toast, 160);
  const last = useRef(toast);
  if (toast) last.current = toast;
  if (!mounted) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex justify-center px-6">
      <div
        role="status"
        aria-live="polite"
        data-state={state}
        className="toast pointer-events-auto max-w-[520px] rounded-lg bg-overlay px-4 py-2.5 text-sm text-fg shadow-[var(--shadow-pop)]"
      >
        {toast ?? last.current}
      </div>
    </div>
  );
}
