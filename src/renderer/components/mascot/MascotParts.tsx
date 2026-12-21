// The places Klötzli shows up. Screens drop these in with one line each, so
// the mascot's behaviour lives here and not spread across the app.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../../store';
import { Mascot, type MascotState } from './Mascot';

/* ------------------------------------------------------------------ chat */

/** Live status under a running turn: thinking, working, or waiting for an approval. */
export function LiveMascot({ thinking }: { thinking: boolean }) {
  // permission prompts, questions and plan approvals all arrive as pending requests
  const pending = useStore((s) => s.permissions.find((p) => p.conversationId === s.currentId)?.kind ?? null);
  const state: MascotState = pending ? 'waiting' : thinking ? 'thinking' : 'working';
  const text = pending === 'question' ? 'Waiting for your answer' : pending ? 'Waiting for your OK' : thinking ? 'Thinking' : 'Working';
  return (
    <div className="flex h-8 items-center gap-2 pl-[5px]" role="status" aria-label={`Claude is ${text.toLowerCase()}`}>
      <Mascot state={state} size={22} animated />
      <span key={text} className="mascot-caption text-xs text-faint">
        {text}
      </span>
    </div>
  );
}

// Successful turns in this app session, for the occasional milestone nod.
let successfulTurns = 0;
const MILESTONES = new Set([10, 25, 50, 100]);
const LONG_TURN_MS = 90_000;
const VERY_LONG_TURN_MS = 300_000;

/**
 * A short reaction after a turn finishes without an error: a hop and "Done".
 * Long turns get a small celebration instead, and every so often a milestone.
 * Errors and stops get nothing here: the error callout speaks for itself.
 */
export function TurnReaction({ conversationId }: { conversationId: string | null }) {
  const running = useStore((s) => (conversationId ? !!s.running[conversationId] : false));
  const lastError = useStore((s) => {
    const list = conversationId ? s.messages[conversationId] : undefined;
    return list?.length ? (list[list.length - 1].error ?? null) : null;
  });
  const [reaction, setReaction] = useState<{ state: MascotState; text: string } | null>(null);
  const prev = useRef({ running, conversationId, startedAt: running ? Date.now() : 0 });

  useEffect(() => {
    const p = prev.current;
    if (p.conversationId !== conversationId) {
      prev.current = { running, conversationId, startedAt: running ? Date.now() : 0 };
      setReaction(null);
      return;
    }
    if (running && !p.running) {
      p.startedAt = Date.now();
      setReaction(null);
    } else if (!running && p.running && !lastError) {
      const took = p.startedAt ? Date.now() - p.startedAt : 0;
      successfulTurns++;
      if (MILESTONES.has(successfulTurns)) setReaction({ state: 'celebrating', text: `Done. That's ${successfulTurns} finished turns this session.` });
      else if (took >= VERY_LONG_TURN_MS) setReaction({ state: 'celebrating', text: 'Done. That was a big one.' });
      else if (took >= LONG_TURN_MS) setReaction({ state: 'celebrating', text: 'Done' });
      else setReaction({ state: 'happy', text: 'Done' });
    }
    p.running = running;
  }, [running, conversationId, lastError]);

  useEffect(() => {
    if (!reaction) return;
    const t = setTimeout(() => setReaction(null), reaction.state === 'celebrating' ? 3200 : 2200);
    return () => clearTimeout(t);
  }, [reaction]);

  if (!reaction) return null;
  return (
    <div className="mascot-caption mt-3 flex h-8 items-center gap-2 pl-[5px]" role="status">
      <Mascot state={reaction.state} size={22} animated />
      <span className="text-xs text-faint">{reaction.text}</span>
    </div>
  );
}

/* ----------------------------------------------------------- empty chat */

// Real shortcuts only (App.tsx, ChatView.tsx). One per day, so it doesn't flicker.
const TIPS = [
  'Ctrl K finds any chat.',
  'Drop files anywhere to attach them.',
  'Esc stops a running turn.',
  'Ctrl B hides the sidebar.',
  'Ctrl N starts a fresh chat.',
  'Ctrl , opens settings.',
];

function greetingLine(hour: number) {
  if (hour < 5) return 'Late one. I’m here.';
  if (hour < 11) return 'Morning.';
  if (hour < 17) return 'Hello again.';
  return 'Evening.';
}

/**
 * The mascot above the new-chat heading. It sleeps until an account is
 * connected, gets curious in a folder it hasn't seen work in yet, and shows a
 * shortcut tip on hover. Poking it is allowed.
 */
export function GreetingMascot({ projectName, freshProject, loggedIn }: { projectName: string | null; freshProject: boolean; loggedIn: boolean }) {
  const base: MascotState = !loggedIn ? 'sleeping' : freshProject ? 'curious' : 'default';
  const [poke, setPoke] = useState<{ state: MascotState; text: string | null } | null>(null);
  const pokes = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const onPoke = () => {
    pokes.current++;
    const n = pokes.current;
    const next =
      n % 7 === 0
        ? { state: 'celebrating' as const, text: 'Alright, alright. Let’s make something.' }
        : n % 3 === 0
          ? { state: 'curious' as const, text: 'Yes?' }
          : { state: 'happy' as const, text: null };
    setPoke(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPoke(null), next.state === 'celebrating' ? 2600 : 1400);
  };

  const now = new Date();
  const tip = TIPS[(now.getFullYear() * 400 + now.getMonth() * 31 + now.getDate()) % TIPS.length];
  const line = !loggedIn
    ? 'Connect an account and I’ll get to work.'
    : freshProject && projectName
      ? `New folder. I’ll have a look around ${projectName}.`
      : greetingLine(now.getHours());

  return (
    <div className="mascot-host group/m flex items-end gap-3">
      <button type="button" aria-label="Say hi to the Atelier mascot" onClick={onPoke} className="no-drag -m-1 rounded-md p-1">
        <Mascot state={poke?.state ?? base} size={52} animated interactive />
      </button>
      <span className="relative mb-1.5 min-w-0 text-xs text-faint">
        {poke?.text ? (
          <span key="poke" className="mascot-caption">
            {poke.text}
          </span>
        ) : (
          <>
            <span className="transition-opacity duration-150 group-hover/m:opacity-0 group-focus-within/m:opacity-0">{line}</span>
            <span className="absolute left-0 top-0 whitespace-nowrap opacity-0 transition-opacity duration-150 group-hover/m:opacity-100 group-focus-within/m:opacity-100">
              Tip: {tip}
            </span>
          </>
        )}
      </span>
    </div>
  );
}

/* --------------------------------------------------------------- shell */

/** Small brand mascot in the sidebar. Changes pose with the app, never loops on its own. */
export function SidebarMascot() {
  const anyRunning = useStore((s) => Object.values(s.running).some(Boolean));
  const loggedIn = useStore((s) => s.auth?.loggedIn ?? true);
  return <Mascot className="no-drag" state={!loggedIn ? 'sleeping' : anyRunning ? 'working' : 'default'} size={20} interactive />;
}

/** First paint while the app loads its state. Fades in only if loading takes a moment. */
export function BootMascot() {
  return (
    <div className="flex h-full items-center justify-center bg-chrome" role="status" aria-label="Starting Atelier">
      <Mascot className="mascot-boot" state="working" size={44} animated />
    </div>
  );
}

/** Empty state block: mascot, one line, an optional hint. For lists that have nothing yet. */
export function MascotEmpty({
  state = 'default',
  title,
  children,
  size = 40,
  animated = false,
}: {
  state?: MascotState;
  title: string;
  children?: ReactNode;
  size?: number;
  animated?: boolean;
}) {
  return (
    <div className="mascot-host flex flex-col items-center px-6 py-8 text-center">
      <Mascot state={state} size={size} animated={animated} interactive />
      <p className="mt-3 text-sm text-fg">{title}</p>
      {children && <div className="mt-1 max-w-[360px] text-sm text-muted">{children}</div>}
    </div>
  );
}
