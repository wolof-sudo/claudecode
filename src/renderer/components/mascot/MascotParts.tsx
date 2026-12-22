// The places Klötzli shows up. Screens drop these in with one line each, so
// the mascot's behaviour lives here and not spread across the app.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore } from '../../store';
import { Mascot, type MascotState } from './Mascot';

/* ------------------------------------------------------------------ chat */

/** What Claude is doing in a chat right now, as a mascot state and a few words. */
function useLiveMood(conversationId: string | null) {
  // permission prompts, questions and plan approvals all arrive as pending requests
  const pending = useStore((s) => s.permissions.find((p) => p.conversationId === conversationId)?.kind ?? null);
  const running = useStore((s) => (conversationId ? !!s.running[conversationId] : false));
  const lastLive = useStore((s) => {
    const b = conversationId ? s.live[conversationId]?.blocks : undefined;
    return b?.length ? b[b.length - 1].type : null;
  });
  if (!running) return null;
  if (pending) return { state: 'waiting' as const, text: pending === 'question' ? 'Waiting for your answer' : 'Waiting for your OK' };
  if (!lastLive || lastLive === 'thinking') return { state: 'thinking' as const, text: 'Thinking' };
  if (lastLive === 'text') return { state: 'working' as const, text: 'Writing' };
  return { state: 'working' as const, text: 'Working' };
}

/** Live status line under a running turn. The words live here; the companion on the composer acts it out. */
export function LiveMascot({ thinking }: { thinking: boolean }) {
  const pending = useStore((s) => s.permissions.find((p) => p.conversationId === s.currentId)?.kind ?? null);
  const text = pending === 'question' ? 'Waiting for your answer' : pending ? 'Waiting for your OK' : thinking ? 'Thinking' : 'Working';
  return (
    <div className="flex h-8 items-center gap-2 pl-[5px]" role="status" aria-label={`Claude is ${text.toLowerCase()}`}>
      <Mascot state={pending ? 'waiting' : thinking ? 'thinking' : 'working'} size={18} />
      <span key={text} className="mascot-caption text-xs text-faint">
        {text}
      </span>
      <span className="working-dots ml-0.5 flex items-center gap-[3px]" aria-hidden>
        <span className="h-[3px] w-[3px] rounded-full bg-faint" />
        <span className="h-[3px] w-[3px] rounded-full bg-faint" />
        <span className="h-[3px] w-[3px] rounded-full bg-faint" />
      </span>
    </div>
  );
}

// Successful turns in this app session, for the occasional milestone nod.
let successfulTurns = 0;
const MILESTONES = new Set([10, 25, 50, 100]);
const LONG_TURN_MS = 90_000;
const VERY_LONG_TURN_MS = 300_000;

type Reaction = { state: MascotState; text: string; ms: number };

/**
 * A short reaction when a turn ends: a hop and "Done", a celebration after
 * long turns and at a few milestones, a puzzled look when it failed.
 * Stopping a turn gets no reaction.
 */
function useTurnReaction(conversationId: string | null) {
  const running = useStore((s) => (conversationId ? !!s.running[conversationId] : false));
  const lastError = useStore((s) => {
    const list = conversationId ? s.messages[conversationId] : undefined;
    return list?.length ? (list[list.length - 1].error ?? null) : null;
  });
  const [reaction, setReaction] = useState<Reaction | null>(null);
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
    } else if (!running && p.running) {
      const took = p.startedAt ? Date.now() - p.startedAt : 0;
      if (lastError === 'Stopped') setReaction(null);
      else if (lastError) setReaction({ state: 'error', text: 'Hmm. That didn’t work.', ms: 3200 });
      else {
        successfulTurns++;
        if (MILESTONES.has(successfulTurns)) setReaction({ state: 'celebrating', text: `${successfulTurns} done this session!`, ms: 3600 });
        else if (took >= VERY_LONG_TURN_MS) setReaction({ state: 'celebrating', text: 'Done. That was a big one.', ms: 3600 });
        else if (took >= LONG_TURN_MS) setReaction({ state: 'celebrating', text: 'Done!', ms: 3000 });
        else setReaction({ state: 'happy', text: 'Done', ms: 2200 });
      }
    }
    p.running = running;
  }, [running, conversationId, lastError]);

  useEffect(() => {
    if (!reaction) return;
    const t = setTimeout(() => setReaction(null), reaction.ms);
    return () => clearTimeout(t);
  }, [reaction]);
  return reaction;
}

// The composer tells the companion when a message goes out.
const sentListeners = new Set<() => void>();
export function notifyMascotSent() {
  sentListeners.forEach((l) => l());
}

const POKE_LINES = ['Hi.', 'Still here.', 'I like this one.', 'Need a hand?', '…', 'Nice beret, right?'];
const AWAY_MS = 10 * 60_000;

/**
 * Klötzli's home: perched on the top edge of the composer in an open chat.
 * It watches you type, hops when you send, acts out what Claude is doing,
 * reacts when a turn ends, looks at the pointer, and otherwise lives quietly
 * (a blink, a glance, fixing its beret every ~17 s). Never covers the input.
 */
export function ComposerMascot({ text }: { text: string }) {
  const conversationId = useStore((s) => s.currentId);
  const live = useLiveMood(conversationId);
  const reaction = useTurnReaction(conversationId);
  const [activity, setActivity] = useState<'typing' | 'sending' | null>(null);
  const [bubble, setBubble] = useState<{ text: string; id: number; ms: number } | null>(null);
  const [poke, setPoke] = useState<MascotState | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pokeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pokes = useRef(0);
  const firstText = useRef(true);

  const say = (t: string, ms = 2600) => setBubble({ text: t, id: Date.now(), ms });

  // typing: lean in while keys are going, relax 1.2 s after the last one
  useEffect(() => {
    if (firstText.current) {
      firstText.current = false;
      return;
    }
    if (!text) return setActivity((a) => (a === 'typing' ? null : a));
    setActivity('typing');
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setActivity((a) => (a === 'typing' ? null : a)), 1200);
  }, [text]);

  useEffect(() => {
    const onSent = () => {
      clearTimeout(typingTimer.current);
      setActivity('sending');
      typingTimer.current = setTimeout(() => setActivity(null), 600);
    };
    sentListeners.add(onSent);
    return () => void sentListeners.delete(onSent);
  }, []);

  useEffect(() => {
    if (reaction) say(reaction.text, reaction.ms);
  }, [reaction]);

  // coming back after a while gets a small hello
  useEffect(() => {
    let hiddenAt = 0;
    const onVis = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) {
        setPoke('happy');
        say('Welcome back.');
        clearTimeout(pokeTimer.current);
        pokeTimer.current = setTimeout(() => setPoke(null), 1600);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(typingTimer.current);
      clearTimeout(pokeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!bubble) return;
    const t = setTimeout(() => setBubble(null), bubble.ms);
    return () => clearTimeout(t);
  }, [bubble]);

  if (!conversationId) return null;

  const onPoke = () => {
    pokes.current++;
    const n = pokes.current;
    const next: MascotState = n % 9 === 0 ? 'celebrating' : n % 4 === 0 ? 'curious' : 'happy';
    setPoke(next);
    if (n % 3 === 0 || next === 'celebrating') say(next === 'celebrating' ? 'Okay, okay. Back to work.' : POKE_LINES[(n / 3) % POKE_LINES.length | 0]);
    clearTimeout(pokeTimer.current);
    pokeTimer.current = setTimeout(() => setPoke(null), next === 'celebrating' ? 1800 : 900);
  };

  const state: MascotState = poke ?? reaction?.state ?? live?.state ?? 'default';
  const resting = !poke && !reaction && !live;
  return (
    <div className="pointer-events-none absolute -top-[33px] right-6 z-10 flex items-end gap-1.5 max-[900px]:right-4">
      {bubble && (
        <span
          key={bubble.id}
          role="status"
          style={{ ['--bubble-ms' as string]: `${bubble.ms}ms` }}
          className="mascot-bubble mb-5 whitespace-nowrap rounded-md bg-overlay px-2 py-1 text-xs text-fg shadow-[var(--shadow-pop)]"
        >
          {bubble.text}
        </span>
      )}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={onPoke}
        className="no-drag pointer-events-auto -m-1 rounded-md p-1"
      >
        <Mascot state={state} size={38} animated={!resting} idle={resting && !activity} interactive tracking={resting && !activity} activity={resting ? activity : null} />
      </button>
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
        <Mascot state={poke?.state ?? base} size={52} animated interactive tracking={base !== 'sleeping'} />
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

/**
 * Small brand mascot in the sidebar. Changes pose with the app: marches while
 * any chat is running in the background, sleeps when not connected, and
 * otherwise only blinks and glances on its slow idle cycle.
 */
export function SidebarMascot() {
  const anyRunning = useStore((s) => Object.values(s.running).some(Boolean));
  const loggedIn = useStore((s) => s.auth?.loggedIn ?? true);
  const state: MascotState = !loggedIn ? 'sleeping' : anyRunning ? 'working' : 'default';
  return <Mascot className="no-drag" state={state} size={22} animated={state !== 'default'} idle={state === 'default'} interactive />;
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
