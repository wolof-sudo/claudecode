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
  PermissionRequest,
  Project,
} from '../shared/types';
import { api } from './api';

export interface LiveTurn {
  messageId: string;
  blocks: Block[];
}

export interface State {
  ready: boolean;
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
export async function boot() {
  const [settings, projects, conversations, running] = await Promise.all([
    api.settings.get(),
    api.projects.list(),
    api.conversations.list(),
    api.agent.running(),
  ]);
  setState({
    settings,
    projects,
    conversations,
    running: Object.fromEntries(running.map((id) => [id, true])),
    ready: true,
  });
  applyThemeClass(settings.theme);
  api.agent.onEvent(onAgentEvent);
  void refreshAuth(false);
  void api.diag.list().then((d) => setState({ diagnostics: d }));
  for (const p of projects) void refreshTrust(p.id);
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
  if (patch.authMode) void refreshAuth(true);
}

export async function openConversation(id: string | null) {
  setState({ currentId: id, changesOpen: id ? state.changesOpen : false });
  if (!id) return;
  if (!state.messages[id]) {
    const msgs = await api.conversations.messages(id);
    setState((s) => ({ messages: { ...s.messages, [id]: msgs } }));
  }
  const c = state.conversations.find((x) => x.id === id);
  if (c?.projectId) void api.projects.touch(c.projectId);
}

export function newChat(projectId: string | null = null) {
  setState({ currentId: null, draftProjectId: projectId, changesOpen: false });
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

export async function send(text: string, attachments: string[], replaceFromMessageId?: string) {
  const s = state;
  if (!s.settings) return;
  let convId = s.currentId;
  try {
    if (!convId) {
      const c = await api.conversations.create(s.draftProjectId);
      convId = c.id;
      setState((st) => ({ conversations: [c, ...st.conversations], currentId: c.id, messages: { ...st.messages, [c.id]: [] } }));
    }
    const conv = state.conversations.find((c) => c.id === convId)!;
    const { userMessage } = await api.agent.send({
      conversationId: convId,
      text,
      attachments,
      model: s.settings.model,
      effort: s.settings.effort,
      permissionMode: s.settings.permissionMode,
      replaceFromMessageId,
    });
    setState((st) => {
      let list = st.messages[convId!] ?? [];
      if (replaceFromMessageId) {
        const i = list.findIndex((m) => m.id === replaceFromMessageId);
        if (i >= 0) list = list.slice(0, i);
      }
      return { messages: { ...st.messages, [convId!]: [...list, userMessage] } };
    });
    if (conv.title === 'New chat') void refreshConversations();
  } catch (e) {
    toast(errMsg(e));
  }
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
      setState((s) => ({ live: { ...s.live, [e.conversationId]: { messageId: e.messageId, blocks: e.blocks } } }));
      return;
    case 'text':
    case 'thinking':
    case 'status':
      return;
    case 'mode-changed':
      setState((s) => (s.settings ? { settings: { ...s.settings, permissionMode: e.mode } } : {}));
      return;
    case 'trust-changed':
      void refreshTrust(e.projectId);
      setState((s) => ({ configVersion: s.configVersion + 1, inspect: {} }));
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
      return;
  }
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
    const messages = { ...s.messages };
    delete messages[id];
    return {
      conversations: s.conversations.filter((c) => c.id !== id),
      messages,
      currentId: s.currentId === id ? null : s.currentId,
    };
  });
}

export function openSettings(section = 'general') {
  setState({ settingsOpen: true, settingsSection: section });
}
