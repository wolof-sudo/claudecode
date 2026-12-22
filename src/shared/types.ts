// Types shared between the main process, the preload bridge and the renderer.
// Nothing in here may contain credentials.

export type Theme = 'system' | 'light' | 'dark';
export type PermissionModeChoice = 'default' | 'acceptEdits' | 'plan';
export type EffortChoice = 'default' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Policy = 'allow' | 'ask' | 'deny';

export interface PermissionPolicies {
  /** Write / Edit / MultiEdit / NotebookEdit */
  fileEdits: Policy;
  /** Bash / PowerShell commands */
  terminal: Policy;
  /** WebFetch / WebSearch */
  network: Policy;
  /** Anything else that asks (MCP tools, unknown tools) */
  other: Policy;
}

export interface AppSettings {
  theme: Theme;
  sendWithEnter: boolean;
  model: string | null; // null = Claude Code default
  effort: EffortChoice;
  permissionMode: PermissionModeChoice;
  policies: PermissionPolicies;
  authMode: 'subscription' | 'apiKey';
  sidebarCollapsed: boolean;
  /** desktop notification when Claude finishes or needs an answer while Atelier is in the background */
  notifications: boolean;
  /** load the connectors of the signed-in claude.ai account (Claude Code does this on its own) */
  claudeAiConnectors: boolean;
  /** connectors whose tools Claude may not use in Atelier, by the name Claude Code reports ("claude.ai Slack") */
  disabledConnectors: string[];
  /** mascot motion: follow the system's reduce-motion setting, always animate, or never */
  mascotMotion: 'system' | 'full' | 'off';
}

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: number;
  lastOpenedAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  projectId: string | null;
  sessionId: string | null;
  starred: boolean;
  model: string | null;
  /** permission mode chosen for this chat; null = the default from the settings */
  permissionMode: PermissionModeChoice | null;
  createdAt: number;
  updatedAt: number;
}

export interface FileChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  /** unified diff text, may be truncated for very large files */
  diff: string;
  additions: number;
  deletions: number;
  /** shell changes only: content before the command (blob id), null = did not exist, missing = not kept */
  before?: string | null;
  /** shell changes only: the file was moved (same content at another path) */
  renamedFrom?: string;
  renamedTo?: string;
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'notice'; kind: 'compact' | 'command' | 'task' | 'hook' | 'info' | 'error'; text: string }
  | {
      type: 'tool';
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: 'running' | 'done' | 'error' | 'denied';
      result?: string;
      change?: FileChange;
      /** files changed by a shell command (scanned before/after, see shellTracker.ts) */
      changes?: FileChange[];
    };

export interface Attachment {
  name: string;
  path: string; // absolute path of the stored copy
  size: number;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  blocks: Block[];
  attachments?: Attachment[];
  /** SDK uuid of the last transcript entry of this message (assistant) */
  sdkUuid?: string | null;
  error?: string | null;
  meta?: {
    costUsd?: number;
    durationMs?: number;
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
    contextWindow?: number;
    /** files changed by this turn can be restored with rewind (file checkpointing was on) */
    checkpoint?: boolean;
  } | null;
  createdAt: number;
}

export interface ModelOption {
  value: string;
  displayName: string;
  description: string;
  supportsEffort: boolean;
  effortLevels: string[];
}

export interface AuthStatus {
  /** true when the bundled Claude Code reports a usable credential */
  loggedIn: boolean;
  /** what Claude Code itself reports, e.g. "claude.ai", "api_key", "none" */
  method: string;
  mode: AppSettings['authMode'];
  hasStoredApiKey: boolean;
  email?: string;
  organization?: string;
  subscriptionType?: string;
  loginExpiresAt?: string | null;
  cliVersion?: string;
  error?: string;
}

export interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface PermissionRequest {
  requestId: string;
  conversationId: string;
  /** tool: an ordinary permission prompt; question: AskUserQuestion; plan: ExitPlanMode */
  kind: 'tool' | 'question' | 'plan';
  toolName: string;
  input: Record<string, unknown>;
  reason?: string;
  blockedPath?: string;
  canRemember: boolean;
  /** kind 'question' */
  questions?: Question[];
}

export interface PermissionAnswer {
  requestId: string;
  decision: 'allow' | 'allowSession' | 'deny';
  /** AskUserQuestion: question text -> answer (multi-select answers comma-separated) */
  answers?: Record<string, string>;
  /** ExitPlanMode: the mode to continue in after approving the plan */
  mode?: 'default' | 'acceptEdits';
  /** ExitPlanMode denied: what to change in the plan */
  feedback?: string;
}

export type AgentEvent =
  | { kind: 'turn-start'; conversationId: string; messageId: string }
  /** the blocks from index `from` on; everything before it is unchanged since the last event */
  | { kind: 'block-snapshot'; conversationId: string; messageId: string; from: number; blocks: Block[] }
  | { kind: 'permission'; request: PermissionRequest }
  | { kind: 'permission-resolved'; conversationId: string; requestId: string }
  | { kind: 'mode-changed'; conversationId: string; mode: PermissionModeChoice }
  | { kind: 'trust-changed'; projectId: string }
  /** the user clicked a notification */
  | { kind: 'open-conversation'; conversationId: string }
  | { kind: 'diagnostic'; entry: DiagEntry }
  | {
      kind: 'turn-end';
      conversationId: string;
      message: ChatMessage;
      conversation: Conversation;
    };

/** A turn that is running right now, for a window that (re)loads in the middle of it. */
export interface LiveState {
  conversationId: string;
  messageId: string;
  blocks: Block[];
  permissions: PermissionRequest[];
}

/** Result of looking for Claude Code sessions on this computer. */
export interface LocalScan {
  /** local Claude Code chats that are in Atelier now */
  total: number;
  added: number;
  /** chats that went on outside Atelier since the last look */
  updated: string[];
}

/** Result of importing a claude.ai data export. */
export interface ExportImport {
  cancelled: boolean;
  added: number;
  updated: string[];
  unchanged: number;
  empty: number;
  projects: number;
}

export interface SearchHit {
  conversationId: string;
  title: string;
  snippet: string;
}

export interface FileEntry {
  path: string; // relative to project root, forward slashes
  isDir: boolean;
}

export interface SendPayload {
  conversationId: string;
  text: string;
  attachments: string[]; // absolute source paths picked by the user
  model: string | null;
  effort: EffortChoice;
  permissionMode: PermissionModeChoice;
  /** Re-run from this user message (regenerate / edit). */
  replaceFromMessageId?: string;
}

export interface AppInfo {
  version: string;
  platform: string;
  userData: string;
  sdkVersion: string;
}

// ------------------------------------------------------------ trust

export interface TrustState {
  /** none: the project has no executable Claude Code configuration */
  status: 'none' | 'trusted' | 'untrusted' | 'changed' | 'incomplete';
  hash: string | null;
  trustedAt: number | null;
  /** status 'incomplete': what could not be checked (the project cannot be trusted until fixed) */
  incomplete?: string[];
}

export interface TrustReview {
  files: string[];
  links: { file: string; target: string }[];
  hooks: { file: string; event: string; matcher: string | null; type: string; command: string }[];
  mcpServers: { name: string; type: string; target: string; envKeys: string[] }[];
  permissions: { allow: string[]; ask: string[]; deny: string[]; defaultMode: string | null; additionalDirectories: string[] };
  envKeys: string[];
  plugins: string[];
  marketplaces: string[];
  helpers: { file: string; key: string; command: string }[];
  skills: string[];
  agents: string[];
  commands: string[];
  warnings: string[];
  truncated: boolean;
  /** non-empty: the check could not cover everything, trusting is refused */
  incomplete: string[];
}

// -------------------------------------------------------- extensions

export type ExtScope = 'user' | 'project';
export type SettingsScopeChoice = 'user' | 'project' | 'local';

export interface SkillDoc {
  name: string;
  scope: ExtScope;
  description: string;
  /** optional frontmatter fields Atelier edits */
  allowedTools: string;
  model: string;
  body: string;
  path: string;
  /** other files in the skill folder (scripts, references) */
  files: string[];
}

export interface AgentDoc {
  name: string;
  scope: ExtScope;
  description: string;
  tools: string;
  model: string;
  body: string;
  path: string;
}

export interface CommandDoc {
  name: string;
  scope: ExtScope;
  description: string;
  argumentHint: string;
  allowedTools: string;
  model: string;
  body: string;
  path: string;
}

export interface ExtensionLists {
  skills: SkillDoc[];
  agents: AgentDoc[];
  commands: CommandDoc[];
  errors: string[];
}

export const HOOK_EVENT_NAMES = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'SessionStart',
  'SessionEnd',
  'PreCompact',
  'PostCompact',
  'PermissionRequest',
  'PermissionDenied',
  'InstructionsLoaded',
  'ConfigChange',
  'CwdChanged',
  'FileChanged',
] as const;

export interface HookEntry {
  event: string;
  matcher: string;
  type: 'command';
  command: string;
  timeout: number | null;
}

export interface HooksFile {
  scope: SettingsScopeChoice;
  path: string;
  hooks: HookEntry[];
  /** hooks of other types (http, prompt, agent …) that Atelier shows but does not edit */
  otherHooks: number;
  disableAllHooks: boolean;
  error?: string;
}

export type McpScope = 'user' | 'local' | 'project';

export interface McpServerEntry {
  name: string;
  scope: McpScope;
  type: 'stdio' | 'http' | 'sse' | 'ws' | string;
  command: string;
  args: string[];
  url: string;
  /** names only: values never leave the main process */
  envKeys: string[];
  headerKeys: string[];
  /** project servers: approved / rejected in the user's local Claude Code state */
  approval?: 'approved' | 'rejected' | 'pending';
}

export interface McpServerInput {
  name: string;
  scope: McpScope;
  type: 'stdio' | 'http' | 'sse';
  command: string;
  args: string[];
  url: string;
  /** empty value = keep the stored value (when editing) */
  env: Record<string, string>;
  headers: Record<string, string>;
  /** name of the server being edited (to rename / replace) */
  replaces?: string;
}

export interface McpLiveStatus {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | string;
  error?: string;
  scope?: string;
  source?: string;
  serverInfo?: { name: string; version: string };
  tools: { name: string; description?: string }[];
}

export interface PluginInfo {
  id: string;
  name: string;
  marketplace: string;
  version: string;
  scope: string;
  enabled: boolean;
  builtin: boolean;
  description: string;
  installPath?: string;
  hasUserConfig?: boolean;
  /** environment variables the plugin's MCP servers need, and whether each has a value (never the value) */
  variables: { name: string; set: boolean }[];
}

export interface AvailablePlugin {
  pluginId: string;
  name: string;
  description: string;
  marketplaceName: string;
  version: string;
  source: string;
}

export interface MarketplaceInfo {
  name: string;
  source: string;
  location: string;
}

export interface PluginCatalog {
  installed: PluginInfo[];
  available: AvailablePlugin[];
  marketplaces: MarketplaceInfo[];
  error?: string;
}

export interface CliResult {
  ok: boolean;
  message: string;
  /** a marketplace-declared command that must be shown to the user before it may run */
  confirmCommand?: { command: string; sha256: string };
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  argumentHint: string;
  builtin: boolean;
}

export interface InspectResult {
  projectId: string | null;
  trusted: boolean;
  commands: SlashCommandInfo[];
  agents: { name: string; description: string; model?: string }[];
  mcp: McpLiveStatus[];
  plugins: { name: string; path: string; version?: string }[];
  outputStyle: string;
  error?: string;
  at: number;
}

export interface DiagEntry {
  id: number;
  at: number;
  level: 'info' | 'warn' | 'error';
  source: 'hook' | 'mcp' | 'plugin' | 'claude' | 'app' | 'trust';
  conversationId?: string;
  text: string;
  detail?: string;
}
