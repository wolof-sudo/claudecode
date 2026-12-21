// Atelier component primitives. Every interactive surface in the app is built from these,
// so states (hover, press, focus, disabled, busy) and motion stay identical everywhere.
import { Check, ChevronDown } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(' ');
}

/* ---------------------------------------------------------------- presence
   Keeps an element mounted long enough to play its exit transition.
   `state` drives CSS via data-state, so transitions can be interrupted. */
export function usePresence(open: boolean, exitMs = 140) {
  const [mounted, setMounted] = useState(open);
  const [state, setStateRaw] = useState<'open' | 'closed'>(open ? 'open' : 'closed');
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      setStateRaw('closed');
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setStateRaw('open')));
      return () => cancelAnimationFrame(r);
    }
    setStateRaw('closed');
    const t = setTimeout(() => setMounted(false), exitMs);
    return () => clearTimeout(t);
  }, [open, exitMs]);
  return { mounted, state };
}

/** True only after `flag` has been on for `delay` ms, so fast work never flashes a spinner. */
export function useDelayed(flag: boolean, delay = 300) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!flag) {
      setOn(false);
      return;
    }
    const t = setTimeout(() => setOn(true), delay);
    return () => clearTimeout(t);
  }, [flag, delay]);
  return on;
}

function useOutside(ref: React.RefObject<HTMLElement | null>, active: boolean, onOutside: () => void) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    if (!active) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) cb.current();
    };
    window.addEventListener('mousedown', down);
    return () => window.removeEventListener('mousedown', down);
  }, [active, ref]);
}

/* ------------------------------------------------------------------ spinner */
export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={cx('shrink-0 animate-spin', className)} aria-hidden>
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.75" />
      <path d="M14.25 8A6.25 6.25 0 0 0 8 1.75" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ buttons */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-solid';
type Size = 'sm' | 'md' | 'lg';

const BTN_BASE =
  'relative inline-flex select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-[background-color,color,box-shadow,opacity,transform] duration-[120ms] ease-out active:translate-y-px disabled:pointer-events-none disabled:opacity-45';
const BTN_VARIANT: Record<Variant, string> = {
  primary: 'bg-accent text-accent-fg hover:bg-accent-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]',
  secondary: 'bg-raised text-fg shadow-[0_0_0_1px_var(--line-strong)] hover:bg-[color-mix(in_srgb,var(--raised),var(--fg)_5%)] active:bg-[color-mix(in_srgb,var(--raised),var(--fg)_8%)]',
  ghost: 'text-muted hover:bg-hover hover:text-fg active:bg-press',
  danger: 'text-bad shadow-[0_0_0_1px_var(--line-strong)] bg-raised hover:bg-bad-soft',
  'danger-solid': 'bg-bad text-white hover:opacity-90',
};
const BTN_SIZE: Record<Size, string> = {
  sm: 'h-7 px-2.5 text-xs',
  md: 'h-8 px-3 text-sm',
  lg: 'h-9 px-4 text-sm',
};

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; tip?: string }
>(function Button({ variant = 'secondary', size = 'md', loading, tip, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      data-tip={tip}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cx(BTN_BASE, BTN_VARIANT[variant], BTN_SIZE[size], loading && '!opacity-80', className)}
      {...rest}
    >
      {loading && <Spinner size={13} />}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: 'sm' | 'md'; active?: boolean; tip?: string | false }
>(function IconButton({ label, size = 'md', active, tip, className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      data-tip={tip === false ? undefined : (tip ?? label)}
      aria-pressed={active}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-md text-muted transition-[background-color,color] duration-[120ms] hover:bg-hover hover:text-fg active:bg-press disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-7 w-7' : 'h-8 w-8',
        active && 'bg-selected text-fg',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

/* ------------------------------------------------------------------ toggle */
export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'group relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors duration-200 disabled:opacity-45',
        checked ? 'bg-accent' : 'bg-[color-mix(in_srgb,var(--fg)_18%,transparent)] hover:bg-[color-mix(in_srgb,var(--fg)_24%,transparent)]',
      )}
    >
      <span
        className={cx(
          'absolute left-[3px] top-[3px] h-4 w-4 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.25)] transition-transform duration-200 ease-[var(--ease-out)] group-active:scale-x-110',
          checked ? 'translate-x-4' : 'translate-x-0',
        )}
      />
    </button>
  );
}

/* --------------------------------------------------------------- segmented */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'md',
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md bg-hover p-0.5">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cx(
            'rounded-[5px] font-medium transition-[background-color,color,box-shadow] duration-[120ms]',
            size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-sm',
            value === v ? 'bg-raised text-fg shadow-[0_0_0_1px_var(--line),0_1px_2px_rgba(0,0,0,0.08)]' : 'text-muted hover:text-fg',
          )}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------- menu basics */
function focusItem(container: HTMLElement | null, dir: 1 | -1 | 'first' | 'last' | 'selected') {
  if (!container) return;
  const items = [...container.querySelectorAll<HTMLElement>('[role=option],[role=menuitem],[role=menuitemradio]')].filter(
    (el) => !el.hasAttribute('disabled'),
  );
  if (!items.length) return;
  const idx = items.indexOf(document.activeElement as HTMLElement);
  let next: HTMLElement | undefined;
  if (dir === 'first') next = items[0];
  else if (dir === 'last') next = items[items.length - 1];
  else if (dir === 'selected') next = items.find((i) => i.getAttribute('aria-selected') === 'true' || i.getAttribute('aria-checked') === 'true') ?? items[0];
  else next = items[(idx + dir + items.length) % items.length];
  next?.focus();
}

export function menuKeys(e: ReactKeyboardEvent<HTMLElement>, close: () => void) {
  const c = e.currentTarget;
  if (e.key === 'ArrowDown') (e.preventDefault(), focusItem(c, 1));
  else if (e.key === 'ArrowUp') (e.preventDefault(), focusItem(c, -1));
  else if (e.key === 'Home') (e.preventDefault(), focusItem(c, 'first'));
  else if (e.key === 'End') (e.preventDefault(), focusItem(c, 'last'));
  else if (e.key === 'Escape' || e.key === 'Tab') (e.preventDefault(), e.stopPropagation(), close());
}

const MENU_SURFACE = 'pop z-50 rounded-lg bg-overlay p-1 shadow-[var(--shadow-pop)] outline-none';

export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  shortcut,
  disabled,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  shortcut?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none transition-colors duration-75 disabled:opacity-40',
        danger ? 'text-bad hover:bg-bad-soft focus-visible:bg-bad-soft' : 'text-fg hover:bg-hover focus-visible:bg-hover',
        '[&:focus-visible]:outline-none',
      )}
    >
      {icon && <span className={cx('flex w-4 shrink-0 justify-center', danger ? 'text-bad' : 'text-muted')}>{icon}</span>}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="text-xs text-faint">{shortcut}</span>}
    </button>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="mx-2 my-1 h-px bg-line" />;
}

/** Action menu anchored inside a relative parent. */
export function Menu({
  open,
  onClose,
  children,
  align = 'right',
  up = false,
  className,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  align?: 'left' | 'right';
  up?: boolean;
  className?: string;
  label?: string;
}) {
  const { mounted, state } = usePresence(open, 100);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, open, onClose);
  useEffect(() => {
    if (open && state === 'open') focusItem(ref.current, 'first');
  }, [open, state]);
  if (!mounted) return null;
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-state={state}
      onKeyDown={(e) => menuKeys(e, onClose)}
      style={{ '--origin': `${up ? 'bottom' : 'top'} ${align}`, '--pop-shift': up ? '3px' : '-3px' } as CSSProperties}
      className={cx(MENU_SURFACE, 'absolute min-w-[180px]', align === 'right' ? 'right-0' : 'left-0', up ? 'bottom-full mb-1' : 'top-full mt-1', className)}
    >
      {children}
    </div>
  );
}

/** Context menu opened at the pointer (right-click). Rendered in a portal and kept inside the window. */
export function ContextMenu({ at, onClose, children, label }: { at: { x: number; y: number } | null; onClose: () => void; children: ReactNode; label?: string }) {
  const { mounted, state } = usePresence(!!at, 100);
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(at);
  if (at) last.current = at;
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useOutside(ref, !!at, onClose);
  useLayoutEffect(() => {
    if (!mounted || !last.current || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({
      x: Math.min(last.current.x, window.innerWidth - r.width - 8),
      y: Math.min(last.current.y, window.innerHeight - r.height - 8),
    });
  }, [mounted, at]);
  useEffect(() => {
    if (!at) return;
    const close = () => onClose();
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [at, onClose]);
  useEffect(() => {
    if (at && state === 'open') focusItem(ref.current, 'first');
  }, [at, state]);
  if (!mounted || !last.current) return null;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-state={state}
      onKeyDown={(e) => menuKeys(e, onClose)}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: (pos ?? last.current).x, top: (pos ?? last.current).y, '--origin': 'top left' } as CSSProperties}
      className={cx(MENU_SURFACE, 'fixed min-w-[190px]')}
    >
      {children}
    </div>,
    document.body,
  );
}

/* ---------------------------------------------------------------- dropdown */
export interface MenuOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/** Compact select used in the header, the composer and settings. */
export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  icon,
  label,
  align = 'left',
  up = false,
  disabled,
  variant = 'ghost',
  heading,
  shrink = false,
}: {
  value: T;
  options: MenuOption<T>[];
  onChange: (v: T) => void;
  icon?: ReactNode;
  label: string;
  align?: 'left' | 'right';
  up?: boolean;
  disabled?: boolean;
  variant?: 'ghost' | 'field';
  heading?: string;
  /** gives way first when the row gets too narrow */
  shrink?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const { mounted, state } = usePresence(open, 100);
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  }, []);
  useOutside(ref, open, () => close(false));
  useEffect(() => {
    if (open && state === 'open') focusItem(listRef.current, 'selected');
  }, [open, state]);
  const current = options.find((o) => o.value === value);
  return (
    <div className={cx('relative', shrink ? 'min-w-0' : 'shrink-0')} ref={ref}>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-tip={open ? undefined : label}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={cx(
          'inline-flex h-8 max-w-[min(240px,100%)] items-center gap-1.5 rounded-md px-2.5 text-sm transition-[background-color,color,box-shadow] duration-[120ms] disabled:opacity-45',
          variant === 'ghost' && 'text-muted hover:bg-hover hover:text-fg active:bg-press',
          variant === 'field' && 'bg-raised text-fg shadow-[0_0_0_1px_var(--line-strong)] hover:shadow-[0_0_0_1px_color-mix(in_srgb,var(--fg)_28%,transparent)]',
          open && variant === 'ghost' && 'bg-hover text-fg',
        )}
      >
        {icon && <span className="flex shrink-0 opacity-80">{icon}</span>}
        <span className="truncate">{current?.label ?? value}</span>
        <ChevronDown size={13} className={cx('shrink-0 opacity-60 transition-transform duration-150', open && 'rotate-180')} />
      </button>
      {mounted && (
        <div
          ref={listRef}
          role="listbox"
          aria-label={label}
          data-state={state}
          onKeyDown={(e) => menuKeys(e, () => close())}
          style={{ '--origin': `${up ? 'bottom' : 'top'} ${align}`, '--pop-shift': up ? '3px' : '-3px' } as CSSProperties}
          className={cx(
            MENU_SURFACE,
            'scroll-thin absolute max-h-[min(420px,70vh)] w-max min-w-[240px] max-w-[340px] overflow-y-auto',
            align === 'right' ? 'right-0' : 'left-0',
            up ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
          )}
        >
          {heading && <div className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-faint">{heading}</div>}
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === value}
              onClick={() => {
                onChange(o.value);
                close();
              }}
              className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-[7px] text-left outline-none transition-colors duration-75 hover:bg-hover focus-visible:bg-hover"
            >
              <span className="min-w-0 flex-1">
                <span className={cx('block text-sm', o.value === value ? 'font-medium text-fg' : 'text-fg')}>{o.label}</span>
                {o.hint && <span className="mt-0.5 block text-xs leading-snug text-muted">{o.hint}</span>}
              </span>
              <Check size={14} className={cx('mt-[3px] shrink-0 text-accent', o.value !== value && 'invisible')} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ dialog */
/** open dialogs, the last one is on top (e.g. a confirmation over the settings) */
const dialogStack: symbol[] = [];
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select,textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function Dialog({
  open,
  onClose,
  label,
  children,
  className,
  initialFocus,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
  className?: string;
  initialFocus?: string;
}) {
  const { mounted, state } = usePresence(open, 140);
  const ref = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    restore.current = document.activeElement as HTMLElement;
    const self = Symbol('dialog');
    dialogStack.push(self);
    const t = requestAnimationFrame(() => {
      const el = ref.current;
      const target = (initialFocus && el?.querySelector<HTMLElement>(initialFocus)) || el?.querySelector<HTMLElement>(FOCUSABLE);
      target?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (dialogStack.at(-1) !== self) return;
      if (e.key === 'Escape') {
        // an open dropdown inside the dialog closes first
        if ((e.target as HTMLElement | null)?.closest?.('[role=listbox],[role=menu]')) return;
        e.stopImmediatePropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
        else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(t);
      window.removeEventListener('keydown', onKey, true);
      dialogStack.splice(dialogStack.indexOf(self), 1);
      restore.current?.focus?.();
    };
  }, [open, initialFocus]);

  if (!mounted) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <div data-state={state} className="scrim absolute inset-0" onMouseDown={() => onCloseRef.current()} />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={label} data-state={state} className={cx('dialog relative bg-panel shadow-[var(--shadow-dialog)]', className)}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------- misc */
export function Kbd({ children, className, onAccent }: { children: ReactNode; className?: string; onAccent?: boolean }) {
  return (
    <kbd
      className={cx(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs px-1 font-sans text-2xs font-medium',
        onAccent
          ? 'text-accent-fg/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.35)]'
          : 'text-muted shadow-[inset_0_0_0_1px_var(--line-strong),inset_0_-1px_0_var(--line-strong)]',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function StatusDot({ tone, pulse, className }: { tone: 'good' | 'bad' | 'idle' | 'accent'; pulse?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx(
        'inline-block h-[7px] w-[7px] shrink-0 rounded-full',
        tone === 'good' && 'bg-good',
        tone === 'bad' && 'bg-bad',
        tone === 'idle' && 'bg-faint',
        tone === 'accent' && 'bg-accent',
        pulse && 'breathe',
        className,
      )}
    />
  );
}

/* ----------------------------------------------------------------- tooltip
   One global layer: any element with data-tip gets a tooltip. The first one
   waits 600 ms, neighbours within 300 ms open instantly. */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [nudge, setNudge] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastHide = 0;
    let current: HTMLElement | null = null;
    const show = (el: HTMLElement) => {
      const text = el.getAttribute('data-tip');
      if (!text) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 56;
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
      setVisible(true);
    };
    const hide = () => {
      clearTimeout(timer);
      if (current) lastHide = Date.now();
      current = null;
      setVisible(false);
    };
    const over = (e: PointerEvent) => {
      const el = (e.target as HTMLElement)?.closest?.('[data-tip]') as HTMLElement | null;
      if (el === current) return;
      if (!el) return hide();
      clearTimeout(timer);
      const warm = Date.now() - lastHide < 300 || current !== null;
      current = el;
      setVisible(false);
      timer = setTimeout(() => current === el && show(el), warm ? 0 : 600);
    };
    const out = (e: PointerEvent) => {
      if (!e.relatedTarget) hide();
    };
    window.addEventListener('pointerover', over);
    window.addEventListener('pointerout', out);
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('keydown', hide, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerover', over);
      window.removeEventListener('pointerout', out);
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('keydown', hide, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const half = r.width / 2;
    const min = 6 + half;
    const max = window.innerWidth - 6 - half;
    setNudge(Math.max(min, Math.min(max, tip.x)) - tip.x);
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={{
        left: tip.x + nudge,
        top: tip.y,
        transform: `translate(-50%, ${tip.below ? '0' : '-100%'})`,
        opacity: visible ? 1 : 0,
        transition: visible ? 'opacity 120ms var(--ease-out)' : 'opacity 60ms linear',
      }}
      className="pointer-events-none fixed z-[80] max-w-[280px] rounded-sm bg-fg px-2 py-1 text-xs font-medium text-bg shadow-[0_4px_12px_rgba(0,0,0,0.18)]"
    >
      {tip.text}
    </div>,
    document.body,
  );
}
