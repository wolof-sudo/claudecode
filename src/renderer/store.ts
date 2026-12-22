// Small global store (useSyncExternalStore) that mirrors main-process state.
import { useSyncExternalStore } from 'react';
import type {
  DiagEntry,
  InspectResult,
  PermissionAnswer,
  TrustState,
  AgentEvent,
  AppSettings,
  AuthStatus,
  Block,
  ChatMessage,
  Conversation,
  ModelOption,
  PermissionModeChoice,
  PermissionRequest,
  Project,
} from '../shared/types';
import { api } from './api';
import { EMPTY_DRAFT, MAX_ATTACHMENTS, applyBlocks, effortFor, isEmptyDraft, restoreIntoDraft, type Draft } from './lib/composer';
import { applyMascotMotion } from './components/mascot/Mascot';

export interface LiveTurn {
  messageId: string;
  blocks: Block[];
}

export interface State {
  ready: boolean;
  bootError: string | null;
  settings: AppSettings | null;
  auth: AuthStatus | null;
  authChecking: boolean;
  models: ModelOption[];
  modelsError: string | null;
  account: Record<string, unknown> | null;
  projects: Project[];
  conversations: Conversation[];
  currentId: string | null;
  /** project chosen for the next new chat (draft) */
  draftProjectId: string | null;
  /** permission mode picked for the next new chat; null = the default from the settings */
  draftMode: PermissionModeChoice | null;
  /** unsent text and files per chat; NEW_CHAT for the start screen */
  drafts: Record<string, Draft | undefined>;
  /** messages written while Claude was still working, sent one by one as turns finish */
  queue: Record<string, Draft[] | undefined>;
  messages: Record<string, ChatMessage[]>;
  live: Record<string, LiveTurn | undefined>;
  running: Record<string, boolean>;
  permissions: PermissionRequest[];
  settingsOpen: boolean;
  settingsSection: string;
  changesOpen: boolean;
  toast: string | null;
  /** trust state per project id */
  trust: Record<string, TrustState | undefined>;
  /** bumped whenever trust or extension configuration changes */
  configVersion: number;
  /** live Claude Code setup per project ('' = plain chats) */
  inspect: Record<string, InspectResult | undefined>;
  diagnostics: DiagEntry[];
  paletteOpen: boolean;
  /** Claude Code chats found on this computer; null = not looked yet */
  localChats: { total: number; error: string | null } | null;
  confirm: ConfirmRequest | null;
}

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

let state: State = {
  ready: false,
  bootError: null,
  settings: null,
  auth: null,
  authChecking: false,
  models: [],
  modelsError: null,
  account: null,
  projects: [],
  conversations: [],
  currentId: null,
  draftProjectId: null,
  draftMode: null,
  drafts: {},
  queue: {},
  messages: {},
  live: {},
  running: {},
  permissions: [],
  settingsOpen: false,
  settingsSection: 'general',
  changesOpen: false,
  toast: null,
  trust: {},
  configVersion: 0,
  inspect: {},
  diagnostics: [],
  paletteOpen: false,
  localChats: null,
  confirm: null,
};

const listeners = new Set<() => void>();
export function getState() {
  return state;
}
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string) {
  setState({ toast: msg });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), 4000);
}

/** Styled replacement for window.confirm(). Resolves true when the named action is chosen. */
export function askConfirm(opts: Omit<ConfirmRequest, 'resolve'>): Promise<boolean> {
  state.confirm?.resolve(false);
  return new Promise((resolve) => setState({ confirm: { ...opts, resolve } }));
}

export function openPalette(open = true) {
  setState({ paletteOpen: open });
}

export function errMsg(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

// ------------------------------------------------------------------ actions
let booted = false;
export async function boot() {
  if (booted) return; // StrictMode runs effects twice in development
  booted = true;
  try {
    api.agent.onEvent(onAgentEvent);
    // Turns run in the main process: after a reload of the window they are still
    // going, possibly waiting for a permission. Events that arrive before this
    // answer are already part of it.
    const live = api.agent.live().then((turns) =>
      setState({
        running: Object.fromEntries(turns.map((t) => [t.conversationId, true])),
        live: Object.fromEntries(turns.map((t) => [t.conversationId, { messageId: t.messageId, blocks: t.blocks }])),
        permissions: turns.flatMap((t) => t.permissions),
      }),
    );
    const [settings, projects, conversations] = await Promise.all([api.settings.get(), api.projects.list(), api.conversations.list(), live]);
    setState({ settings, projects, conversations, ready: true });
    applyThemeClass(settings.theme);
    applyMascotMotion(settings.mascotMotion);
    void refreshAuth(false);
    void api.diag.list().then((d) => setState({ diagnostics: d }));
    for (const p of projects) void refreshTrust(p.id);
    void scanHistory();
    window.addEventListener('focus', () => Date.now() - lastScan > 30_000 && void scanHistory());
  } catch (e) {
    setState({ bootError: errMsg(e) });
  }
}

export function applyThemeClass(theme: AppSettings['theme']) {
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (state.settings) applyThemeClass(state.settings.theme);
});

export async function refreshAuth(forceProbe: boolean) {
  setState({ authChecking: true });
  try {
    const auth = await api.auth.status();
    setState({ auth });
    if (auth.loggedIn) {
      const probe = await api.auth.probe(forceProbe);
      setState({ models: probe.models, account: probe.account, modelsError: probe.error ?? null });
    } else {
      setState({ models: [], account: null });
    }
  } catch (e) {
    setState({ auth: { loggedIn: false, method: 'none', mode: state.settings?.authMode ?? 'subscription', hasStoredApiKey: false, error: errMsg(e) } });
  } finally {
    setState({ authChecking: false });
  }
}

export async function updateSettings(patch: Partial<AppSettings>) {
  const settings = await api.settings.set(patch);
  setState({ settings });
  if (patch.theme) applyThemeClass(patch.theme);
  if (patch.mascotMotion) applyMascotMotion(patch.mascotMotion);
  if (patch.authMode) void refreshAuth(true);
}

export async function openConversation(id: string | null) {
  setState({ currentId: id, changesOpen: id ? state.changesOpen : false, settingsOpen: false });
  if (!id) return;
  if (!state.messages[id]) {
    try {
      const msgs = await api.conversations.messages(id);
      setState((s) => ({ messages: { ...s.messages, [id]: msgs } }));
    } catch (e) {
      toast(`Could not open this chat: ${errMsg(e)}`);
      setState((s) => (s.currentId === id ? { currentId: null } : {}));
      return;
    }
  }
  const c = state.conversations.find((x) => x.id === id);
  if (c?.projectId) void api.projects.touch(c.projectId);
}

export function newChat(projectId: string | null = null) {
  setState({ currentId: null, draftProjectId: projectId, draftMode: null, changesOpen: false, settingsOpen: false });
}

/** Opens a project folder in the file manager and says so when that fails (folder moved or deleted). */
export async function revealProject(id: string) {
  try {
    const problem = await api.projects.reveal(id);
    if (problem) toast(`Could not open the folder: ${problem}`);
  } catch (e) {
    toast(errMsg(e));
  }
}

// ------------------------------------------- chats from outside Atelier
let lastScan = 0;

/** Shows chats that were imported or went on elsewhere; open ones are read again. */
async function showImported(updated: string[]) {
  await Promise.all([refreshProjects(), refreshConversations()]);
  for (const p of state.projects) if (!state.trust[p.id]) void refreshTrust(p.id);
  const stale = updated.filter((id) => !state.running[id]);
  setState((s) => ({ messages: Object.fromEntries(Object.entries(s.messages).filter(([id]) => !stale.includes(id) || id === s.currentId)) }));
  const open = state.currentId;
  if (open && stale.includes(open)) {
    const msgs = await api.conversations.messages(open).catch(() => null);
    if (msgs && !state.running[open]) setState((s) => ({ messages: { ...s.messages, [open]: msgs } }));
  }
}

/** Looks for Claude Code chats on this computer. Quiet unless the user asked for it. */
export async function scanHistory() {
  lastScan = Date.now();
  try {
    const r = await api.history.scan();
    if (r.added || r.updated.length) await showImported(r.updated);
    setState({ localChats: { total: r.total, error: null } });
    return r;
  } catch (e) {
    setState({ localChats: { total: 0, error: errMsg(e) } });
    return null;
  }
}

export async function importClaudeAi() {
  try {
    const r = await api.history.importExport();
    if (r.cancelled) return null;
    await showImported(r.updated);
    return r;
  } catch (e) {
    toast(errMsg(e));
    return null;
  }
}

export async function refreshConversations() {
  setState({ conversations: await api.conversations.list() });
}

export async function refreshProjects() {
  setState({ projects: await api.projects.list() });
}

export async function addProject() {
  const p = await api.projects.add();
  if (p) {
    await refreshProjects();
    void refreshTrust(p.id);
    newChat(p.id);
  }
  return p;
}

// ------------------------------------------------------- drafts and sending
export const NEW_CHAT = 'new';
export const draftKey = (s: Pick<State, 'currentId'>) => s.currentId ?? NEW_CHAT;

export function setDraft(key: string, patch: Partial<Draft>) {
  setState((s) => ({ drafts: { ...s.drafts, [key]: { ...(s.drafts[key] ?? EMPTY_DRAFT), ...patch } } }));
}

/** Adds files to a draft, at most as many as one message can carry. */
export function addAttachments(key: string, paths: string[]) {
  const all = [...new Set([...(state.drafts[key]?.attachments ?? []), ...paths])];
  if (all.length > MAX_ATTACHMENTS) toast(`One message can carry up to ${MAX_ATTACHMENTS} files. The others were not attached.`);
  setDraft(key, { attachments: all.slice(0, MAX_ATTACHMENTS) });
}

/** Nothing the user wrote gets lost: what could not be sent goes back into the message box. */
function giveBack(key: string, unsent: Draft[]) {
  if (unsent.every(isEmptyDraft)) return;
  setState((s) => ({ drafts: { ...s.drafts, [key]: restoreIntoDraft(s.drafts[key], unsent) } }));
}

/** The permission mode the current chat uses. */
export function useChatMode(): PermissionModeChoice {
  return useStore((s) => {
    const own = s.currentId ? s.conversations.find((c) => c.id === s.currentId)?.permissionMode : s.draftMode;
    return own ?? s.settings?.permissionMode ?? 'default';
  });
}

/** Changes the mode of this chat only; the default for new chats is in the settings. */
export async function setChatMode(mode: PermissionModeChoice) {
  const id = state.currentId;
  if (!id) return setState({ draftMode: mode });
  try {
    const c = await api.conversations.update(id, { permissionMode: mode });
    setState((s) => ({ conversations: s.conversations.map((x) => (x.id === id ? { ...x, permissionMode: c.permissionMode } : x)) }));
  } catch (e) {
    toast(errMsg(e));
  }
}

/** Sends from the message box: right away, or after the running turn when Claude is still working. */
export function submit(text: string, attachments: string[]) {
  const id = state.currentId;
  if (id && state.running[id]) {
    setState((s) => ({ queue: { ...s.queue, [id]: [...(s.queue[id] ?? []), { text, attachments }] } }));
    return;
  }
  void send(id, text, attachments);
}

export function unqueue(convId: string, index: number) {
  const item = state.queue[convId]?.[index];
  if (!item) return;
  setState((s) => ({ queue: { ...s.queue, [convId]: (s.queue[convId] ?? []).filter((_, i) => i !== index) } }));
  giveBack(convId, [item]);
}

export async function send(target: string | null, text: string, attachments: string[], replaceFromMessageId?: string) {
  const s = state;
  if (!s.settings) return;
  let convId = target;
  let created = false;
  try {
    if (!convId) {
      let c = await api.conversations.create(s.draftProjectId);
      if (s.draftMode) c = await api.conversations.update(c.id, { permissionMode: s.draftMode });
      convId = c.id;
      created = true;
      setState((st) => ({ conversations: [c, ...st.conversations], currentId: c.id, messages: { ...st.messages, [c.id]: [] }, draftMode: null }));
    }
    const id = convId;
    const conv = state.conversations.find((c) => c.id === id)!;
    setState((st) => ({ running: { ...st.running, [id]: true } }));
    const { userMessage } = await api.agent.send({
      conversationId: id,
      text,
      attachments,
      model: s.settings.model,
      effort: effortFor(s.models, s.settings.model, s.settings.effort),
      permissionMode: conv.permissionMode ?? s.settings.permissionMode,
      replaceFromMessageId,
    });
    setState((st) => {
      // a turn that failed at once can have ended before this answer arrived
      const all = st.messages[id] ?? [];
      const ended = all.filter((m) => m.role === 'assistant' && m.createdAt >= userMessage.createdAt);
      let list = all.filter((m) => !ended.includes(m));
      if (replaceFromMessageId) {
        const i = list.findIndex((m) => m.id === replaceFromMessageId);
        if (i >= 0) list = list.slice(0, i);
      }
      return { messages: { ...st.messages, [id]: [...list, userMessage, ...ended] } };
    });
    if (conv.title === 'New chat') void refreshConversations();
  } catch (e) {
    toast(errMsg(e));
    if (convId) await syncRunning(convId);
    if (created && convId) {
      // the chat never started: go back to the start screen instead of leaving an empty "New chat"
      const wasOpen = state.currentId === convId;
      await deleteConversation(convId).catch(() => undefined);
      if (wasOpen) setState({ draftProjectId: s.draftProjectId, draftMode: s.draftMode });
      giveBack(NEW_CHAT, [{ text, attachments }]);
    } else {
      // a failed retry changed nothing: its text is still there as the message itself
      const original = state.messages[convId ?? '']?.find((m) => m.id === replaceFromMessageId);
      if (!original || textOf(original) !== text) giveBack(convId ?? NEW_CHAT, [{ text, attachments }]);
    }
  }
}

export const textOf = (m: ChatMessage) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');

/** Sends an edited message again; it replaces the old one and everything after it. */
export function resend(m: ChatMessage, text: string = textOf(m)) {
  void send(m.conversationId, text, (m.attachments ?? []).map((a) => a.path), m.id);
}

/** After a failed send: is Claude working in this chat or not? The main process knows. */
async function syncRunning(convId: string) {
  const turns = await api.agent.live().catch(() => []);
  setState((s) => ({ running: { ...s.running, [convId]: turns.some((t) => t.conversationId === convId) } }));
}

export async function stop(convId: string) {
  await api.agent.stop(convId);
}

function onAgentEvent(e: AgentEvent) {
  switch (e.kind) {
    case 'turn-start':
      setState((s) => ({
        running: { ...s.running, [e.conversationId]: true },
        live: { ...s.live, [e.conversationId]: { messageId: e.messageId, blocks: [] } },
      }));
      return;
    case 'block-snapshot':
      setState((s) => ({ live: { ...s.live, [e.conversationId]: { messageId: e.messageId, blocks: applyBlocks(s.live[e.conversationId]?.blocks ?? [], e.from, e.blocks) } } }));
      return;
    case 'mode-changed':
      setState((s) => ({ conversations: s.conversations.map((c) => (c.id === e.conversationId ? { ...c, permissionMode: e.mode } : c)) }));
      return;
    case 'trust-changed':
      void refreshTrust(e.projectId);
      setState((s) => ({ configVersion: s.configVersion + 1, inspect: {} }));
      return;
    case 'open-conversation':
      if (state.conversations.some((c) => c.id === e.conversationId)) void openConversation(e.conversationId);
      return;
    case 'diagnostic':
      setState((s) => ({ diagnostics: [...s.diagnostics.slice(-299), e.entry] }));
      return;
    case 'permission':
      setState((s) => ({ permissions: [...s.permissions, e.request] }));
      return;
    case 'permission-resolved':
      setState((s) => ({ permissions: s.permissions.filter((p) => p.requestId !== e.requestId) }));
      return;
    case 'turn-end':
      if (e.conversation.projectId) void refreshTrust(e.conversation.projectId);
      setState((s) => {
        const list = s.messages[e.conversationId];
        return {
          running: { ...s.running, [e.conversationId]: false },
          live: { ...s.live, [e.conversationId]: undefined },
          messages: list ? { ...s.messages, [e.conversationId]: [...list, e.message] } : s.messages,
          conversations: [e.conversation, ...s.conversations.filter((c) => c.id !== e.conversation.id)],
          permissions: s.permissions.filter((p) => p.conversationId !== e.conversationId),
        };
      });
      continueQueue(e.conversationId, !!e.message.error);
      return;
  }
}

/** Sends the next waiting message, or hands all of them back when the turn failed or was stopped. */
function continueQueue(convId: string, failed: boolean) {
  const waiting = state.queue[convId] ?? [];
  if (!waiting.length) return;
  setState((s) => ({ queue: { ...s.queue, [convId]: failed ? undefined : waiting.slice(1) } }));
  if (failed) giveBack(convId, waiting);
  else void send(convId, waiting[0].text, waiting[0].attachments);
}

export async function answerPermission(requestId: string, decision: PermissionAnswer['decision'], extra: Omit<PermissionAnswer, 'requestId' | 'decision'> = {}) {
  await api.agent.answer({ requestId, decision, ...extra });
  setState((s) => ({ permissions: s.permissions.filter((p) => p.requestId !== requestId) }));
}

export async function refreshTrust(projectId: string) {
  try {
    const t = await api.trust.state(projectId);
    setState((s) => ({ trust: { ...s.trust, [projectId]: t } }));
  } catch {
    /* project folder may be gone */
  }
}

/** Live Claude Code setup (slash commands, agents, MCP status) for a project or for plain chats. */
export async function loadInspect(projectId: string | null, force = false): Promise<InspectResult | undefined> {
  const key = projectId ?? '';
  if (!force && state.inspect[key] && Date.now() - state.inspect[key]!.at < 120_000) return state.inspect[key];
  try {
    const r = await api.agent.inspect(projectId, force);
    setState((s) => ({ inspect: { ...s.inspect, [key]: r } }));
    return r;
  } catch (e) {
    toast(errMsg(e));
    return undefined;
  }
}

export function configChanged() {
  setState((s) => ({ configVersion: s.configVersion + 1, inspect: {} }));
}

export async function setStarred(id: string, starred: boolean) {
  const c = await api.conversations.update(id, { starred });
  setState((s) => ({ conversations: s.conversations.map((x) => (x.id === id ? c : x)) }));
}

export async function renameConversation(id: string, title: string) {
  const c = await api.conversations.update(id, { title });
  setState((s) => ({ conversations: s.conversations.map((x) => (x.id === id ? c : x)) }));
}

export async function deleteConversation(id: string) {
  await api.conversations.remove(id);
  setState((s) => {
    const without = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== id)) as Record<string, T>;
    return {
      conversations: s.conversations.filter((c) => c.id !== id),
      messages: without(s.messages),
      drafts: without(s.drafts),
      queue: without(s.queue),
      running: without(s.running),
      live: without(s.live),
      permissions: s.permissions.filter((p) => p.conversationId !== id),
      currentId: s.currentId === id ? null : s.currentId,
    };
  });
}

export function openSettings(section = 'general') {
  setState({ settingsOpen: true, settingsSection: section });
}
