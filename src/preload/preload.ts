// The only bridge between the renderer and the main process. It exposes a fixed
// list of operations; no Node.js API, no raw ipcRenderer, no credentials.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AgentEvent,
  AppInfo,
  AppSettings,
  AuthStatus,
  ChatMessage,
  Conversation,
  FileEntry,
  ModelOption,
  Project,
  SearchHit,
  SendPayload,
} from '../shared/types.js';

const inv = <T>(channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg) as Promise<T>;

const api = {
  appInfo: () => inv<AppInfo>('app:info'),
  settings: {
    get: () => inv<AppSettings>('settings:get'),
    set: (patch: Partial<AppSettings>) => inv<AppSettings>('settings:set', patch),
  },
  auth: {
    status: () => inv<AuthStatus>('auth:status'),
    login: (kind: 'claudeai' | 'console') => inv<{ started: boolean; message?: string }>('auth:login', kind),
    logout: () => inv<void>('auth:logout'),
    setApiKey: (key: string) => inv<void>('auth:setApiKey', key),
    clearApiKey: () => inv<void>('auth:clearApiKey'),
    openTerminal: () => inv<void>('auth:openTerminal'),
    probe: (force?: boolean) =>
      inv<{ models: ModelOption[]; account: Record<string, unknown> | null; error?: string }>('auth:probe', force),
  },
  projects: {
    list: () => inv<Project[]>('projects:list'),
    add: () => inv<Project | null>('projects:add'),
    rename: (id: string, name: string) => inv<void>('projects:rename', { id, name }),
    remove: (id: string) => inv<void>('projects:remove', id),
    touch: (id: string) => inv<void>('projects:touch', id),
    files: (id: string) => inv<FileEntry[]>('projects:files', id),
    readFile: (id: string, rel: string) => inv<string>('projects:readFile', { id, rel }),
    getClaudeMd: (id: string) => inv<string | null>('projects:getClaudeMd', id),
    setClaudeMd: (id: string, content: string) => inv<void>('projects:setClaudeMd', { id, content }),
    reveal: (id: string) => inv<string>('projects:reveal', id),
  },
  conversations: {
    list: () => inv<Conversation[]>('conv:list'),
    create: (projectId: string | null) => inv<Conversation>('conv:create', projectId),
    update: (id: string, patch: { title?: string; starred?: boolean }) => inv<Conversation>('conv:update', { id, patch }),
    remove: (id: string) => inv<void>('conv:delete', id),
    messages: (id: string) => inv<ChatMessage[]>('conv:messages', id),
    search: (q: string) => inv<SearchHit[]>('conv:search', q),
  },
  agent: {
    send: (p: SendPayload) => inv<{ userMessage: ChatMessage }>('agent:send', p),
    stop: (conversationId: string) => inv<boolean>('agent:stop', conversationId),
    running: () => inv<string[]>('agent:running'),
    answer: (requestId: string, decision: 'allow' | 'allowSession' | 'deny') =>
      inv<boolean>('agent:permission', { requestId, decision }),
    onEvent: (cb: (e: AgentEvent) => void) => {
      const listener = (_: unknown, e: AgentEvent) => cb(e);
      ipcRenderer.on('agent:event', listener);
      return () => ipcRenderer.removeListener('agent:event', listener);
    },
  },
  files: {
    pick: () => inv<string[]>('dialog:pickFiles'),
    /** Absolute path of a dropped File object (Electron's supported way). */
    pathFor: (file: File) => webUtils.getPathForFile(file),
  },
  openExternal: (url: string) => inv<void>('shell:openExternal', url),
  platform: process.platform,
};

export type AtelierApi = typeof api;
contextBridge.exposeInMainWorld('atelier', api);
