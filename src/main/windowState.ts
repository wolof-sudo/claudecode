// Remembered window position. Pure functions, so they can be tested without Electron.
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState extends Partial<Rect> {
  width: number;
  height: number;
  maximized?: boolean;
}

export const DEFAULT_WINDOW: WindowState = { width: 1240, height: 820 };
/** this much of the title bar must be on a screen, or the window cannot be grabbed */
const MIN_VISIBLE = 120;
const TITLE_BAR = 44;

export function parseWindowState(raw: string | null): WindowState {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<WindowState> | null;
    const num = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
    if (!v || !num(v.width) || !num(v.height)) return DEFAULT_WINDOW;
    return { width: v.width, height: v.height, x: num(v.x) ? v.x : undefined, y: num(v.y) ? v.y : undefined, maximized: v.maximized === true };
  } catch {
    return DEFAULT_WINDOW;
  }
}

/**
 * Drops the saved position when it is no longer on any screen (an external
 * monitor was unplugged, the resolution changed), so the window opens centred
 * on the main screen instead of invisibly outside of it.
 */
export function placeWindow(saved: WindowState, workAreas: Rect[]): WindowState {
  const { x, y, width, height, maximized } = saved;
  if (x === undefined || y === undefined) return { width, height, maximized };
  const reachable = workAreas.some((a) => {
    const overlap = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
    return overlap >= MIN_VISIBLE && y >= a.y - TITLE_BAR / 2 && y + TITLE_BAR <= a.y + a.height;
  });
  return reachable ? saved : { width, height, maximized };
}
