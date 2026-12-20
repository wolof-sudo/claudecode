// The agent: every turn runs the real Claude Code agent loop through the
// Claude Agent SDK's query(). Sessions are resumed with the SDK's own session
// ids, permissions go through the SDK's canUseTool callback, and file changes
// are captured with the SDK's PreToolUse/PostToolUse hooks.
import {
  query,
  type CanUseTool,
  type HookCallback,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { createTwoFilesPatch } from 'diff';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentEvent,
  Attachment,
  Block,
  ChatMessage,
  Conversation,
  FileChange,
  ModelOption,
  PermissionPolicies,
  SendPayload,
} from '../shared/types.js';
import type { Auth } from './auth.js';
import { claudeExecutablePath } from './claudeBinary.js';
import type { Store } from './db.js';
import { projectExecutableConfig } from './projects.js';

const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const TERMINAL_TOOLS = ['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'KillBash'];
const NETWORK_TOOLS = ['WebFetch', 'WebSearch'];
const MAX_RESULT = 20_000;
const MAX_DIFF_SOURCE = 400_000;

const CHAT_SYSTEM_PROMPT = `You are Claude, a helpful, honest assistant made by Anthropic, used here inside a desktop chat app.
Answer clearly and format with Markdown when it helps. When the user attaches files, their absolute paths are listed in the message: read them with the Read tool (it handles text, images and PDFs). You may search or fetch the web when current information is needed. You are not working in a code project in this conversation, so do not try to modify files.`;

type Decision = 'allow' | 'allowSession' | 'deny';

interface PendingPermission {
  conversationId: string;
  resolve: (d: Decision) => void;
}

interface Running {
  abort: AbortController;
  query: Query | null;
  stopped: boolean;
}

export interface AgentPaths {
  scratch: string;
  attachments: string;
}

/**
 * Asks the user whether a project's executable Claude Code configuration
 * (hooks, MCP servers, plugins …) may be used. Must resolve false when unsure.
 */
export type ConfirmProjectTrust = (projectPath: string, files: string[]) => Promise<boolean>;

export class AgentManager {
  private running = new Map<string, Running>();
  private pending = new Map<string, PendingPermission>();
  private modelCache: { at: number; models: ModelOption[]; account: Record<string, unknown> | null } | null = null;

  constructor(
    private store: Store,
    private auth: Auth,
    private emit: (e: AgentEvent) => void,
    private paths: AgentPaths,
    private confirmTrust: ConfirmProjectTrust = async () => false,
  ) {}

  /**
   * Trust gate (audit fix, P0). Claude Code runs hooks and starts MCP servers
   * from a project's .claude/settings*.json and .mcp.json without any prompt.
   * The CLI asks "Do you trust this folder?" first; the SDK does not, so
   * Atelier asks itself, and asks again whenever those files change.
   * Untrusted projects run with user settings only (no project settings,
   * no project CLAUDE.md).
   */
  private async projectTrusted(projectPath: string): Promise<boolean> {
    const cfg = projectExecutableConfig(projectPath);
    if (!cfg.hash) return true;
    const key = `trust:${projectPath}`;
    if (this.store.getKv(key) === cfg.hash) return true;
    let ok = false;
    try {
      ok = await this.confirmTrust(projectPath, cfg.files);
    } catch {
      ok = false;
    }
    if (ok) this.store.setKv(key, cfg.hash);
    return ok;
  }

  isRunning(conversationId: string) {
    return this.running.has(conversationId);
  }

  runningIds() {
    return [...this.running.keys()];
  }

  // ------------------------------------------------------------------ probe
  /**
   * Starts Claude Code without sending a prompt and asks it which models and
   * which account it has. No model request is made, so this costs no usage.
   */
  async probe(force = false): Promise<{ models: ModelOption[]; account: Record<string, unknown> | null; error?: string }> {
    if (!force && this.modelCache && Date.now() - this.modelCache.at < 10 * 60_000) return this.modelCache;
    const ac = new AbortController();
    const idle: AsyncIterable<never> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise((res) => ac.signal.addEventListener('abort', () => res({ done: true, value: undefined as never }))),
      }),
    };
    const q = query({
      prompt: idle,
      options: {
        abortController: ac,
        cwd: os.homedir(),
        env: await this.auth.childEnv(),
        pathToClaudeCodeExecutable: claudeExecutablePath(),
        settingSources: [],
        persistSession: false,
      },
    });
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Claude Code did not answer within 45 s')), 45_000));
    try {
      const [models, account] = await Promise.race([Promise.all([q.supportedModels(), q.accountInfo()]), timeout]);
      const result = {
        at: Date.now(),
        models: models.map((m) => ({
          value: m.value,
          displayName: m.displayName,
          description: m.description,
          supportsEffort: !!m.supportsEffort,
          effortLevels: (m.supportedEffortLevels ?? []) as string[],
        })),
        account: account as Record<string, unknown>,
      };
      this.modelCache = result;
      return result;
    } catch (e) {
      return { models: this.modelCache?.models ?? [], account: null, error: (e as Error).message };
    } finally {
      ac.abort();
    }
  }

  invalidateProbe() {
    this.modelCache = null;
  }

  // ----------------------------------------------------------- permissions
  answerPermission(requestId: string, decision: Decision) {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    p.resolve(decision);
    this.emit({ kind: 'permission-resolved', conversationId: p.conversationId, requestId });
    return true;
  }

  pendingFor(conversationId: string) {
    return [...this.pending.entries()].filter(([, p]) => p.conversationId === conversationId).map(([id]) => id);
  }

  private makeCanUseTool(conversationId: string, policies: PermissionPolicies, deniedIds: Set<string>): CanUseTool {
    return async (toolName, input, opts) => {
      const policy = policies[categorize(toolName)];
      if (policy === 'allow') return { behavior: 'allow', updatedInput: input };
      if (policy === 'deny') {
        if (opts.toolUseID) deniedIds.add(opts.toolUseID);
        return { behavior: 'deny', message: `The user's permission settings block ${toolName}.` };
      }
      const requestId = randomUUID();
      const decision = await new Promise<Decision>((resolve) => {
        this.pending.set(requestId, { conversationId, resolve });
        opts.signal.addEventListener('abort', () => {
          if (this.pending.delete(requestId)) {
            this.emit({ kind: 'permission-resolved', conversationId, requestId });
            resolve('deny');
          }
        });
        this.emit({
          kind: 'permission',
          request: {
            requestId,
            conversationId,
            toolName,
            input: sanitizeInput(input),
            reason: opts.decisionReason,
            blockedPath: opts.blockedPath,
            canRemember: !!opts.suggestions?.length,
          },
        });
      });
      if (decision === 'deny') {
        if (opts.toolUseID) deniedIds.add(opts.toolUseID);
        return { behavior: 'deny', message: 'The user denied this action.' } satisfies PermissionResult;
      }
      const result: PermissionResult = { behavior: 'allow', updatedInput: input };
      if (decision === 'allowSession' && opts.suggestions?.length) {
        result.updatedPermissions = opts.suggestions.map((s: PermissionUpdate) =>
          'destination' in s ? ({ ...s, destination: 'session' } as PermissionUpdate) : s,
        );
        // Audit fix (P1): 'session' rules live only as long as this Claude Code
        // process, i.e. this one turn. Remember them for the rest of the chat.
        this.rememberChatRules(conversationId, opts.suggestions);
      }
      return result;
    };
  }

  /** What the user granted with "Always allow in this chat" (rules + directories). */
  chatGrants(conversationId: string): { rules: string[]; dirs: string[] } {
    try {
      const v = JSON.parse(this.store.getKv(`chatGrants:${conversationId}`) ?? '{}') as { rules?: unknown; dirs?: unknown };
      const strs = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []);
      return { rules: strs(v.rules), dirs: strs(v.dirs) };
    } catch {
      return { rules: [], dirs: [] };
    }
  }

  private rememberChatRules(conversationId: string, suggestions: PermissionUpdate[]) {
    const cur = this.chatGrants(conversationId);
    const rules = new Set(cur.rules);
    const dirs = new Set(cur.dirs);
    for (const s of suggestions) {
      if (s.type === 'addRules' && s.behavior === 'allow') {
        for (const r of s.rules) rules.add(r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName);
      } else if (s.type === 'addDirectories') {
        for (const d of s.directories) dirs.add(d);
      }
    }
    this.store.setKv(`chatGrants:${conversationId}`, JSON.stringify({ rules: [...rules].slice(0, 200), dirs: [...dirs].slice(0, 50) }));
  }

  // ------------------------------------------------------------------ send
  async send(payload: SendPayload): Promise<{ userMessage: ChatMessage }> {
    const conv = this.store.getConversation(payload.conversationId);
    if (!conv) throw new Error('Conversation not found');
    if (this.running.has(conv.id)) throw new Error('Claude is still working in this conversation.');

    const project = conv.projectId ? this.store.getProject(conv.projectId) : null;
    if (conv.projectId && (!project || !existsSync(project.path))) {
      throw new Error('The project folder for this conversation no longer exists.');
    }

    // Regenerate / edit: fork the SDK session at the end of the previous assistant turn.
    let resume: string | undefined = conv.sessionId ?? undefined;
    let resumeSessionAt: string | undefined;
    let forkSession = false;
    if (payload.replaceFromMessageId) {
      const history = this.store.listMessages(conv.id);
      const idx = history.findIndex((m) => m.id === payload.replaceFromMessageId);
      if (idx < 0 || history[idx].role !== 'user') throw new Error('Message to replace not found');
      const prevAssistant = [...history.slice(0, idx)].reverse().find((m) => m.role === 'assistant');
      if (prevAssistant?.sdkUuid && conv.sessionId) {
        resumeSessionAt = prevAssistant.sdkUuid;
        forkSession = true;
      } else {
        resume = undefined; // replacing the first turn: start fresh
      }
      this.store.truncateFrom(payload.replaceFromMessageId);
    }

    const attachments = this.copyAttachments(conv.id, payload.attachments);
    const userMessage: ChatMessage = {
      id: randomUUID(),
      conversationId: conv.id,
      role: 'user',
      blocks: [{ type: 'text', text: payload.text }],
      attachments: attachments.length ? attachments : undefined,
      createdAt: Date.now(),
    };
    this.store.saveMessage(userMessage);

    let convNow: Conversation = conv;
    if (conv.title === 'New chat' && payload.text.trim()) {
      convNow = this.store.updateConversation(conv.id, { title: makeTitle(payload.text) });
    }
    if (payload.model !== conv.model) convNow = this.store.updateConversation(conv.id, { model: payload.model });

    const promptText = attachments.length
      ? `${payload.text}\n\nAttached files (read them as needed):\n${attachments.map((a) => `- ${a.path}`).join('\n')}`
      : payload.text;

    void this.runTurn(convNow, project?.path ?? null, promptText, payload, { resume, resumeSessionAt, forkSession });
    return { userMessage };
  }

  stop(conversationId: string) {
    const r = this.running.get(conversationId);
    if (!r) return false;
    r.stopped = true;
    for (const id of this.pendingFor(conversationId)) this.answerPermission(id, 'deny');
    r.query?.interrupt().catch(() => undefined);
    setTimeout(() => r.abort.abort(), 1500);
    return true;
  }

  stopAll() {
    for (const r of this.running.values()) r.abort.abort();
  }

  private copyAttachments(conversationId: string, sources: string[]): Attachment[] {
    if (!sources.length) return [];
    const dir = path.join(this.paths.attachments, conversationId);
    mkdirSync(dir, { recursive: true });
    return sources.map((src) => {
      const st = statSync(src);
      if (!st.isFile()) throw new Error(`${src} is not a file`);
      if (st.size > 50 * 1024 * 1024) throw new Error(`${path.basename(src)} is larger than 50 MB`);
      const dest = path.join(dir, `${randomUUID().slice(0, 8)}-${path.basename(src)}`);
      copyFileSync(src, dest);
      return { name: path.basename(src), path: dest, size: st.size };
    });
  }

  private async runTurn(
    conv: Conversation,
    projectPath: string | null,
    prompt: string,
    payload: SendPayload,
    sess: { resume?: string; resumeSessionAt?: string; forkSession: boolean },
  ) {
    const settings = this.store.getSettings();
    const isCoding = !!projectPath;
    const cwd = projectPath ?? path.join(this.paths.scratch, conv.id);
    mkdirSync(cwd, { recursive: true });
    const attachDir = path.join(this.paths.attachments, conv.id);

    const assistant: ChatMessage = {
      id: randomUUID(),
      conversationId: conv.id,
      role: 'assistant',
      blocks: [],
      sdkUuid: null,
      createdAt: Date.now(),
    };
    const blocks = assistant.blocks;
    const deniedIds = new Set<string>();
    const before = new Map<string, { abs: string; rel: string; content: string | null }>();
    const streamedMessageIds = new Set<string>();
    const running: Running = { abort: new AbortController(), query: null, stopped: false };
    this.running.set(conv.id, running);
    this.emit({ kind: 'turn-start', conversationId: conv.id, messageId: assistant.id });

    let snapshotTimer: NodeJS.Timeout | null = null;
    const snapshot = (immediate = false) => {
      const fire = () => {
        snapshotTimer = null;
        this.emit({ kind: 'block-snapshot', conversationId: conv.id, messageId: assistant.id, blocks: structuredClone(blocks) });
      };
      if (immediate) {
        if (snapshotTimer) clearTimeout(snapshotTimer);
        fire();
      } else if (!snapshotTimer) snapshotTimer = setTimeout(fire, 40);
    };
    const findTool = (id: string) => blocks.find((b): b is Extract<Block, { type: 'tool' }> => b.type === 'tool' && b.id === id);

    const preHook: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse') return {};
      const fp = filePathOf(input.tool_input);
      if (fp) {
        const abs = path.isAbsolute(fp) ? fp : path.join(cwd, fp);
        before.set(input.tool_use_id, { abs, rel: relPath(cwd, abs), content: readSmall(abs) });
      }
      return {};
    };
    const postHook: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PostToolUse') return {};
      const b = before.get(input.tool_use_id);
      if (b) {
        const after = readSmall(b.abs);
        const change = makeChange(b.rel, b.content, after);
        const tool = findTool(input.tool_use_id);
        if (tool && change) {
          tool.change = change;
          snapshot();
        }
      }
      return {};
    };

    const disallowed = ['AskUserQuestion'];
    const allowed: string[] = [];
    const pol = settings.policies;
    const apply = (p: typeof pol.fileEdits, names: string[]) => {
      if (p === 'deny') disallowed.push(...names);
      if (p === 'allow') allowed.push(...names);
    };
    apply(pol.fileEdits, EDIT_TOOLS);
    apply(pol.terminal, TERMINAL_TOOLS);
    apply(pol.network, NETWORK_TOOLS);
    const grants = this.chatGrants(conv.id);
    allowed.push(...grants.rules);

    const trusted = isCoding ? await this.projectTrusted(cwd) : true;

    const options: Options = {
      abortController: running.abort,
      cwd,
      additionalDirectories: [...(existsSync(attachDir) ? [attachDir] : []), ...grants.dirs.filter((d) => existsSync(d))],
      env: await this.auth.childEnv(),
      pathToClaudeCodeExecutable: claudeExecutablePath(),
      includePartialMessages: true,
      permissionMode: isCoding ? payload.permissionMode : 'default',
      canUseTool: this.makeCanUseTool(conv.id, pol, deniedIds),
      allowedTools: allowed,
      disallowedTools: disallowed,
      settingSources: isCoding && trusted ? ['user', 'project', 'local'] : ['user'],
      systemPrompt: isCoding ? { type: 'preset', preset: 'claude_code' } : CHAT_SYSTEM_PROMPT,
      hooks: isCoding
        ? {
            PreToolUse: [{ matcher: EDIT_TOOLS.join('|'), hooks: [preHook] }],
            PostToolUse: [{ matcher: EDIT_TOOLS.join('|'), hooks: [postHook] }],
          }
        : undefined,
      stderr: (d) => {
        if (process.env.ATELIER_DEBUG) process.stderr.write(`[claude] ${d}`);
      },
    };
    if (!isCoding) options.tools = ['Read', 'Glob', 'Grep', ...(pol.network === 'deny' ? [] : NETWORK_TOOLS)];
    if (payload.model) options.model = payload.model;
    if (payload.effort !== 'default') options.effort = payload.effort;
    if (sess.resume) options.resume = sess.resume;
    if (sess.resumeSessionAt) options.resumeSessionAt = sess.resumeSessionAt;
    if (sess.forkSession) options.forkSession = true;

    let errorText: string | null = null;
    try {
      const q = query({ prompt, options });
      running.query = q;
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        this.handleMessage(msg, { conv, assistant, blocks, streamedMessageIds, deniedIds, snapshot, findTool });
        if (msg.type === 'result') {
          if (msg.subtype !== 'success') {
            const errs = (msg as { errors?: string[] }).errors;
            errorText = errs?.length ? errs.join('\n') : `Claude stopped: ${msg.subtype.replace(/_/g, ' ')}`;
          } else if (msg.is_error) {
            errorText = typeof msg.result === 'string' && msg.result ? msg.result : 'The request failed.';
          }
        }
      }
    } catch (e) {
      if (!running.stopped) errorText = friendlyError((e as Error).message);
    } finally {
      if (snapshotTimer) clearTimeout(snapshotTimer);
      this.running.delete(conv.id);
      for (const id of this.pendingFor(conv.id)) this.answerPermission(id, 'deny');
      for (const b of blocks) if (b.type === 'tool' && b.status === 'running') b.status = running.stopped ? 'error' : 'done';
      assistant.error = running.stopped ? 'Stopped' : errorText;
      // drop empty trailing text blocks
      assistant.blocks = blocks.filter((b) => !(b.type === 'text' && !b.text.trim()));
      // Audit fix (P2): the chat may have been deleted while the turn ran.
      const fresh = this.store.getConversation(conv.id);
      if (fresh) {
        try {
          this.store.saveMessage(assistant);
        } catch (e) {
          assistant.error = `${assistant.error ? assistant.error + '\n' : ''}Could not save this answer: ${(e as Error).message}`;
        }
        this.emit({ kind: 'turn-end', conversationId: conv.id, message: assistant, conversation: this.store.getConversation(conv.id) ?? fresh });
      }
    }
  }

  private handleMessage(
    msg: SDKMessage,
    ctx: {
      conv: Conversation;
      assistant: ChatMessage;
      blocks: Block[];
      streamedMessageIds: Set<string>;
      deniedIds: Set<string>;
      snapshot: (immediate?: boolean) => void;
      findTool: (id: string) => Extract<Block, { type: 'tool' }> | undefined;
    },
  ) {
    const { blocks, snapshot } = ctx;
    switch (msg.type) {
      case 'system': {
        if (msg.subtype === 'init') {
          if (msg.session_id && msg.session_id !== ctx.conv.sessionId) {
            this.store.updateConversation(ctx.conv.id, { sessionId: msg.session_id });
            ctx.conv.sessionId = msg.session_id;
          }
          ctx.assistant.meta = { ...(ctx.assistant.meta ?? {}), model: msg.model };
        }
        return;
      }
      case 'stream_event': {
        if (msg.parent_tool_use_id) return;
        const ev = msg.event as { type: string; message?: { id?: string }; content_block?: { type: string }; delta?: { type: string; text?: string; thinking?: string } };
        if (ev.type === 'message_start' && ev.message?.id) ctx.streamedMessageIds.add(ev.message.id);
        else if (ev.type === 'content_block_start') {
          if (ev.content_block?.type === 'text') blocks.push({ type: 'text', text: '' });
          else if (ev.content_block?.type === 'thinking') blocks.push({ type: 'thinking', text: '' });
        } else if (ev.type === 'content_block_delta' && ev.delta) {
          const last = blocks[blocks.length - 1];
          if (ev.delta.type === 'text_delta' && last?.type === 'text') last.text += ev.delta.text ?? '';
          else if (ev.delta.type === 'thinking_delta' && last?.type === 'thinking') last.text += ev.delta.thinking ?? '';
          snapshot();
        }
        return;
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) return;
        ctx.assistant.sdkUuid = msg.uuid;
        const content = (msg.message?.content ?? []) as Array<{ type: string; id?: string; name?: string; input?: unknown; text?: string; thinking?: string }>;
        const wasStreamed = !!msg.message?.id && ctx.streamedMessageIds.has(msg.message.id);
        for (const c of content) {
          if (c.type === 'tool_use' && c.id && !ctx.findTool(c.id)) {
            blocks.push({ type: 'tool', id: c.id, name: c.name ?? 'tool', input: (c.input ?? {}) as Record<string, unknown>, status: 'running' });
          } else if (!wasStreamed && c.type === 'text' && c.text) {
            blocks.push({ type: 'text', text: c.text });
          } else if (!wasStreamed && c.type === 'thinking' && c.thinking) {
            blocks.push({ type: 'thinking', text: c.thinking });
          }
        }
        snapshot(true);
        return;
      }
      case 'user': {
        if (msg.parent_tool_use_id) return;
        const content = msg.message?.content;
        if (!Array.isArray(content)) return;
        for (const c of content as Array<{ type: string; tool_use_id?: string; content?: unknown; is_error?: boolean }>) {
          if (c.type !== 'tool_result' || !c.tool_use_id) continue;
          const tool = ctx.findTool(c.tool_use_id);
          if (!tool) continue;
          tool.result = truncate(toolResultText(c.content));
          tool.status = ctx.deniedIds.has(c.tool_use_id) ? 'denied' : c.is_error ? 'error' : 'done';
          if (tool.status !== 'done') delete tool.change;
        }
        snapshot(true);
        return;
      }
      case 'result': {
        ctx.assistant.meta = {
          ...(ctx.assistant.meta ?? {}),
          costUsd: msg.total_cost_usd,
          durationMs: msg.duration_ms,
        };
        return;
      }
      default:
        return;
    }
  }
}

// ---------------------------------------------------------------- helpers

export function categorize(toolName: string): keyof PermissionPolicies {
  if (EDIT_TOOLS.includes(toolName)) return 'fileEdits';
  if (TERMINAL_TOOLS.includes(toolName)) return 'terminal';
  if (NETWORK_TOOLS.includes(toolName)) return 'network';
  return 'other';
}

function makeTitle(text: string) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= 52) return line;
  const cut = line.slice(0, 52);
  const sp = cut.lastIndexOf(' ');
  return (sp > 30 ? cut.slice(0, sp) : cut) + '…';
}

function filePathOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const o = input as Record<string, unknown>;
  const v = o.file_path ?? o.notebook_path ?? o.path;
  return typeof v === 'string' ? v : null;
}

function relPath(cwd: string, abs: string) {
  const r = path.relative(cwd, abs);
  return (r.startsWith('..') ? abs : r).split(path.sep).join('/');
}

function readSmall(abs: string): string | null {
  try {
    const st = statSync(abs);
    if (!st.isFile()) return null;
    if (st.size > MAX_DIFF_SOURCE) return `<<large file: ${st.size} bytes>>`;
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
}

function makeChange(rel: string, beforeText: string | null, afterText: string | null): FileChange | null {
  if (beforeText === afterText) return null;
  const kind: FileChange['kind'] = beforeText === null ? 'added' : afterText === null ? 'deleted' : 'modified';
  const patch = createTwoFilesPatch(`a/${rel}`, `b/${rel}`, beforeText ?? '', afterText ?? '', '', '', { context: 3 });
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { path: rel, kind, diff: truncate(patch, 120_000), additions, deletions };
}

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        const o = c as { type?: string; text?: string };
        if (o.type === 'text') return o.text ?? '';
        if (o.type === 'image') return '[image]';
        return '';
      })
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

function truncate(s: string, max = MAX_RESULT) {
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s;
}

function sanitizeInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = typeof v === 'string' && v.length > 20_000 ? v.slice(0, 20_000) + '…' : v;
  }
  return out;
}

function friendlyError(msg: string): string {
  if (/consumer.?terms/i.test(msg)) {
    return 'Your Claude account needs to accept updated terms. Open Settings → Account and click "Open Claude Code in a terminal" to review them, then try again.';
  }
  if (/not logged in|login expired|invalid api key|authentication|401/i.test(msg)) {
    return `Authentication failed: ${msg}\nConnect your account in Settings → Account.`;
  }
  return msg;
}
