// The only bridge between the renderer and the main process. It exposes a fixed
// list of operations; no Node.js API, no raw ipcRenderer, no credentials.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AgentEvent,
  AppInfo,
  AppSettings,
  AuthStatus,
  ChatMessage,
  CliResult,
  Conversation,
  DiagEntry,
  ExportImport,
  ExtScope,
  ExtensionLists,
  FileEntry,
  HookEntry,
  HooksFile,
  InspectResult,
  LiveState,
  LocalScan,
  McpScope,
  McpServerEntry,
  McpServerInput,
  ModelOption,
  PermissionAnswer,
  PermissionModeChoice,
  PluginCatalog,
  Project,
  SearchHit,
  SendPayload,
  SettingsScopeChoice,
  TrustReview,
  TrustState,
} from '../shared/types.js';

type Pid = string | null;
type PluginScope = 'user' | 'project' | 'local';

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
    update: (id: string, patch: { title?: string; starred?: boolean; permissionMode?: PermissionModeChoice | null }) => inv<Conversation>('conv:update', { id, patch }),
    remove: (id: string) => inv<void>('conv:delete', id),
    messages: (id: string) => inv<ChatMessage[]>('conv:messages', id),
    search: (q: string) => inv<SearchHit[]>('conv:search', q),
  },
  history: {
    /** adds the Claude Code chats of this computer (terminal, VS Code, Claude Desktop) */
    scan: () => inv<LocalScan>('history:scan'),
    /** opens a file dialog for the claude.ai data export */
    importExport: () => inv<ExportImport>('history:importExport'),
  },
  agent: {
    send: (p: SendPayload) => inv<{ userMessage: ChatMessage }>('agent:send', p),
    stop: (conversationId: string) => inv<boolean>('agent:stop', conversationId),
    live: () => inv<LiveState[]>('agent:live'),
    answer: (a: PermissionAnswer) => inv<boolean>('agent:permission', a),
    inspect: (projectId: Pid, force = false) => inv<InspectResult>('agent:inspect', { projectId, force }),
    rewind: (conversationId: string, messageId: string, dryRun: boolean) =>
      inv<{ canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number; notRestorable?: string[] }>('agent:rewind', { conversationId, messageId, dryRun }),
    chatGrants: (conversationId: string) => inv<{ rules: string[]; dirs: string[] }>('agent:chatGrants', conversationId),
    clearChatGrants: (conversationId: string) => inv<void>('agent:clearChatGrants', conversationId),
    onEvent: (cb: (e: AgentEvent) => void) => {
      const listener = (_: unknown, e: AgentEvent) => cb(e);
      ipcRenderer.on('agent:event', listener);
      return () => ipcRenderer.removeListener('agent:event', listener);
    },
  },
  trust: {
    state: (projectId: string) => inv<TrustState>('trust:state', projectId),
    review: (projectId: string) => inv<{ state: TrustState; review: TrustReview }>('trust:review', projectId),
    /** opens a native confirmation dialog in the main process */
    grant: (projectId: string) => inv<boolean>('trust:grant', projectId),
    revoke: (projectId: string) => inv<void>('trust:revoke', projectId),
  },
  ext: {
    list: (projectId: Pid) => inv<ExtensionLists>('ext:list', projectId),
    saveSkill: (p: { projectId: Pid; scope: ExtScope; name: string; description: string; allowedTools: string; model: string; body: string; replaces?: string }) =>
      inv<string>('ext:saveSkill', p),
    saveAgent: (p: { projectId: Pid; scope: ExtScope; name: string; description: string; tools: string; model: string; body: string; replaces?: string }) =>
      inv<string>('ext:saveAgent', p),
    saveCommand: (p: {
      projectId: Pid;
      scope: ExtScope;
      name: string;
      description: string;
      argumentHint: string;
      allowedTools: string;
      model: string;
      body: string;
      replaces?: string;
    }) => inv<string>('ext:saveCommand', p),
    remove: (p: { projectId: Pid; kind: 'skill' | 'agent' | 'command'; scope: ExtScope; name: string }) => inv<void>('ext:delete', p),
  },
  hooks: {
    read: (projectId: Pid, scope: SettingsScopeChoice) => inv<HooksFile>('hooks:read', { projectId, scope }),
    /** new commands are confirmed in a native dialog */
    write: (projectId: Pid, scope: SettingsScopeChoice, hooks: HookEntry[]) => inv<CliResult>('hooks:write', { projectId, scope, hooks }),
  },
  mcp: {
    list: (projectId: Pid) => inv<McpServerEntry[]>('mcp:list', projectId),
    save: (projectId: Pid, server: McpServerInput) => inv<CliResult>('mcp:save', { projectId, server }),
    remove: (projectId: Pid, scope: McpScope, name: string) => inv<CliResult>('mcp:remove', { projectId, scope, name }),
    login: (projectId: Pid, name: string) => inv<CliResult>('mcp:login', { projectId, name }),
    logout: (projectId: Pid, name: string) => inv<CliResult>('mcp:logout', { projectId, name }),
  },
  plugins: {
    catalog: (projectId: Pid) => inv<PluginCatalog>('plugins:catalog', projectId),
    details: (projectId: Pid, id: string) => inv<string>('plugins:details', { projectId, id }),
    install: (projectId: Pid, id: string, scope: PluginScope) => inv<CliResult>('plugins:install', { projectId, id, scope }),
    uninstall: (projectId: Pid, id: string, scope: PluginScope) => inv<CliResult>('plugins:uninstall', { projectId, id, scope }),
    setEnabled: (projectId: Pid, id: string, scope: PluginScope, enabled: boolean) => inv<CliResult>('plugins:setEnabled', { projectId, id, scope, enabled }),
    /** stores a value a plugin needs, encrypted; an empty value removes it */
    setVariable: (name: string, value: string) => inv<void>('plugins:setVariable', { name, value }),
    update: (projectId: Pid, id: string) => inv<CliResult>('plugins:update', { projectId, id }),
    addMarketplace: (projectId: Pid, source: string, scope: PluginScope) => inv<CliResult>('market:add', { projectId, source, scope }),
    removeMarketplace: (projectId: Pid, name: string) => inv<CliResult>('market:remove', { projectId, name }),
    updateMarketplace: (projectId: Pid, name: string | null) => inv<CliResult>('market:update', { projectId, name }),
  },
  diag: {
    list: () => inv<DiagEntry[]>('diag:list'),
    clear: () => inv<void>('diag:clear'),
  },
  files: {
    pick: () => inv<string[]>('dialog:pickFiles'),
    /** Absolute path of a dropped File object (Electron's supported way). */
    pathFor: (file: File) => webUtils.getPathForFile(file),
    /** Stores a pasted image that has no path on disk (a screenshot) and returns its path. */
    savePasted: (name: string, data: Uint8Array) => inv<string>('files:savePasted', { name, data }),
  },
  openExternal: (url: string) => inv<void>('shell:openExternal', url),
  platform: process.platform,
};

export type AtelierApi = typeof api;
contextBridge.exposeInMainWorld('atelier', api);
