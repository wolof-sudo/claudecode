// Lets mascots look at the mouse pointer. One pointermove listener for all of
// them, batched to one update per frame, and only while at least one tracking
// mascot is mounted. The eyes move at most ~1.8 units and drift back to the
// middle when the pointer rests or leaves the window.

const tracked = new Set<HTMLElement>();
let frame = 0;
let last: { x: number; y: number } | null = null;
let rest: ReturnType<typeof setTimeout> | undefined;

const MAX_X = 1.8;
const MAX_Y = 1.3;
const REACH = 260; // px from the mascot at which the eyes reach their maximum
const REST_MS = 3500;

function motionOff() {
  const root = document.documentElement;
  const pref = root.getAttribute('data-mascot-motion');
  if (pref === 'off') return true;
  if (pref === 'full') return false;
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function apply() {
  frame = 0;
  for (const el of tracked) {
    if (!last) {
      el.style.removeProperty('--look-x');
      el.style.removeProperty('--look-y');
      continue;
    }
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    const dx = (last.x - (r.left + r.width / 2)) / REACH;
    const dy = (last.y - (r.top + r.height * 0.45)) / REACH;
    const k = Math.min(1, Math.hypot(dx, dy)) / (Math.hypot(dx, dy) || 1);
    el.style.setProperty('--look-x', `${(dx * k * MAX_X).toFixed(2)}px`);
    el.style.setProperty('--look-y', `${(dy * k * MAX_Y).toFixed(2)}px`);
  }
}
const schedule = () => {
  if (!frame) frame = requestAnimationFrame(apply);
};

function onMove(e: PointerEvent) {
  if (document.hidden || motionOff()) return;
  last = { x: e.clientX, y: e.clientY };
  schedule();
  clearTimeout(rest);
  rest = setTimeout(() => {
    last = null;
    schedule();
  }, REST_MS);
}
function onLeave() {
  last = null;
  schedule();
}

/** Starts tracking for one mascot element. Returns the cleanup. */
export function trackPointer(el: HTMLElement) {
  if (tracked.size === 0) {
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
  }
  tracked.add(el);
  return () => {
    tracked.delete(el);
    el.style.removeProperty('--look-x');
    el.style.removeProperty('--look-y');
    if (tracked.size === 0) {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      clearTimeout(rest);
      last = null;
    }
  };
}
