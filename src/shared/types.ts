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
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | {
      type: 'tool';
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: 'running' | 'done' | 'error' | 'denied';
      result?: string;
      change?: FileChange;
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
  meta?: { costUsd?: number; durationMs?: number; model?: string } | null;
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

export interface PermissionRequest {
  requestId: string;
  conversationId: string;
  toolName: string;
  input: Record<string, unknown>;
  reason?: string;
  blockedPath?: string;
  canRemember: boolean;
}

export type AgentEvent =
  | { kind: 'turn-start'; conversationId: string; messageId: string }
  | { kind: 'text'; conversationId: string; messageId: string; delta: string }
  | { kind: 'thinking'; conversationId: string; messageId: string; delta: string }
  | { kind: 'block-snapshot'; conversationId: string; messageId: string; blocks: Block[] }
  | { kind: 'permission'; request: PermissionRequest }
  | { kind: 'permission-resolved'; conversationId: string; requestId: string }
  | { kind: 'status'; conversationId: string; text: string | null }
  | {
      kind: 'turn-end';
      conversationId: string;
      message: ChatMessage;
      conversation: Conversation;
    };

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
