// The agent: every turn runs the real Claude Code agent loop through the
// Claude Agent SDK's query(). Sessions are resumed with the SDK's own session
// ids, permissions go through the SDK's canUseTool callback, and file changes
// are captured with the SDK's PreToolUse/PostToolUse hooks.
//
// Claude Code features exposed here (all through the SDK, nothing simulated):
//   - project trust gate for hooks / MCP servers / plugins / permission rules
//   - AskUserQuestion and plan approval (ExitPlanMode) through canUseTool
//   - slash commands (sent as the prompt, expanded by Claude Code itself)
//   - file checkpoints + rewindFiles(), token usage, compaction notices
//   - hook execution events, MCP/plugin load errors → diagnostics
//   - inspect(): commands, agents and live MCP status from a real session
import {
  query,
  type CanUseTool,
  type HookCallback,
  type Options,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { createTwoFilesPatch } from 'diff';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentEvent,
  Attachment,
  Block,
  ChatMessage,
  Conversation,
  FileChange,
  InspectResult,
  LiveState,
  ModelOption,
  PermissionAnswer,
  PermissionPolicies,
  PermissionRequest,
  Question,
  SendPayload,
  TrustReview,
} from '../shared/types.js';
import type { Auth } from './auth.js';
import { claudeExecutablePath } from './claudeBinary.js';
import type { Store } from './db.js';
import { Diagnostics } from './diagnostics.js';
import { BlobStore, ShellTracker, restoreShellChanges, type ShellChange } from './shellTracker.js';
import { fingerprintProject, reviewProject, TrustStore } from './trust.js';

const EDIT_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const TERMINAL_TOOLS = ['Bash', 'PowerShell', 'BashOutput', 'KillShell', 'KillBash'];
/** tools that run commands which can change files outside Claude Code's checkpoints */
const SHELL_TOOLS = ['Bash', 'PowerShell'];
const NETWORK_TOOLS = ['WebFetch', 'WebSearch'];
/**
 * How long the first model request waits for MCP servers that are still
 * starting. Every message starts a fresh Claude Code process, whose own limit is
 * 2 seconds: slower servers (npx on Windows, a cold remote server) were then
 * missing from the answer, now and then or every time. The wait ends as soon as
 * all servers have connected or failed.
 */
const MCP_STARTUP_WAIT_MS = 10_000;
/** Tools that are always shown to the user, whatever the permission policy says. */
const INTERACTIVE_TOOLS = ['AskUserQuestion', 'ExitPlanMode'];
const MAX_RESULT = 20_000;
const MAX_DIFF_SOURCE = 400_000;

const CHAT_SYSTEM_PROMPT = `You are Claude, a helpful, honest assistant made by Anthropic, used here inside a desktop chat app.
Answer clearly and format with Markdown when it helps. When the user attaches files, their absolute paths are listed in the message: read them with the Read tool (it handles text, images and PDFs). You may search or fetch the web when current information is needed. You are not working in a code project in this conversation, so do not try to modify files.`;

type Decision = Omit<PermissionAnswer, 'requestId'>;

interface PendingPermission {
  conversationId: string;
  request: PermissionRequest;
  resolve: (d: Decision) => void;
}

interface Running {
  abort: AbortController;
  query: Query | null;
  stopped: boolean;
  messageId: string;
  blocks: Block[];
}

export interface AgentPaths {
  scratch: string;
  attachments: string;
}

/**
 * Asks the user whether a project's executable Claude Code configuration
 * (hooks, MCP servers, plugins …) may be used. Must resolve false when unsure.
 * Runs in the main process (native dialog) so the renderer cannot answer it.
 */
export type ConfirmProjectTrust = (projectPath: string, review: TrustReview) => Promise<boolean>;

export class AgentManager {
  private running = new Map<string, Running>();
  private pending = new Map<string, PendingPermission>();
  private modelCache: { at: number; models: ModelOption[]; account: Record<string, unknown> | null } | null = null;
  private inspectCache = new Map<string, InspectResult>();
  private shellTrackers = new Map<string, ShellTracker>();
  /** plugin servers whose failure a chat was already told about: `${conversationId}\0${server}` */
  private toldAbout = new Set<string>();
  readonly trust: TrustStore;
  readonly diag: Diagnostics;

  constructor(
    private store: Store,
    private auth: Auth,
    private emit: (e: AgentEvent) => void,
    private paths: AgentPaths,
    private confirmTrust: ConfirmProjectTrust = async () => false,
    deps: { trust?: TrustStore; diag?: Diagnostics } = {},
  ) {
    this.trust = deps.trust ?? new TrustStore(store);
    this.diag = deps.diag ?? new Diagnostics((entry) => this.emit({ kind: 'diagnostic', entry }));
  }

  /**
   * Trust gate (audit P0, extended). Untrusted projects run with user settings
   * only: no project hooks, MCP servers, plugins, permission rules, skills,
   * agents, commands or CLAUDE.md. The user is asked once per configuration;
   * "Don't trust" is remembered for this app run so every message does not
   * re-open the dialog (it can be changed in Settings → Projects).
   */
  private async projectTrusted(projectPath: string, projectId: string | null): Promise<boolean> {
    const fp = fingerprintProject(projectPath);
    const st = this.trust.state(projectPath, fp);
    if (st.status === 'none' || st.status === 'trusted') return true;
    if (st.status === 'incomplete') {
      // fail closed: a configuration Atelier could not check completely is never offered for trust
      if (!this.trust.wasDeclined(projectPath, fp.hash!)) {
        this.trust.decline(projectPath, fp.hash!);
        this.diag.add({ level: 'warn', source: 'trust', text: `Running ${projectPath} in restricted mode: its Claude Code configuration could not be checked completely (${fp.incomplete.slice(0, 3).join('; ')})` });
        if (projectId) this.emit({ kind: 'trust-changed', projectId });
      }
      return false;
    }
    if (this.trust.wasDeclined(projectPath, fp.hash!)) return false;
    let ok = false;
    try {
      ok = await this.confirmTrust(projectPath, reviewProject(projectPath, fp));
    } catch {
      ok = false;
    }
    if (ok) this.trust.grant(projectPath, fp.hash!);
    else this.trust.decline(projectPath, fp.hash!);
    this.diag.add({
      level: ok ? 'info' : 'warn',
      source: 'trust',
      text: ok ? `Trusted the Claude Code configuration of ${projectPath}` : `Running ${projectPath} in restricted mode (configuration not trusted)`,
    });
    if (projectId) this.emit({ kind: 'trust-changed', projectId });
    this.inspectCache.clear();
    return ok;
  }

  isRunning(conversationId: string) {
    return this.running.has(conversationId);
  }

  runningIds() {
    return [...this.running.keys()];
  }

  /** Everything a window needs to show turns that were already running when it loaded. */
  liveStates(): LiveState[] {
    return [...this.running].map(([conversationId, r]) => ({
      conversationId,
      messageId: r.messageId,
      blocks: structuredClone(r.blocks),
      permissions: [...this.pending.values()].filter((p) => p.conversationId === conversationId).map((p) => p.request),
    }));
  }

  // ------------------------------------------------------------------ probe
  /**
   * Starts Claude Code without sending a prompt and asks it which models and
   * which account it has. No model request is made, so this costs no usage.
   */
  async probe(force = false): Promise<{ models: ModelOption[]; account: Record<string, unknown> | null; error?: string }> {
    if (!force && this.modelCache && Date.now() - this.modelCache.at < 10 * 60_000) return this.modelCache;
    const { q, ac } = this.idleQuery({ cwd: os.homedir(), env: await this.auth.childEnv(), settingSources: [], persistSession: false });
    try {
      const [models, account] = await withTimeout(Promise.all([q.supportedModels(), q.accountInfo()]), 45_000);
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

  invalidateInspect() {
    this.inspectCache.clear();
  }

  /** A Claude Code process with no prompt, for control requests only (no model call). */
  private idleQuery(opts: Partial<Options>) {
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
        pathToClaudeCodeExecutable: claudeExecutablePath(),
        stderr: () => undefined,
        ...opts,
      },
    });
    return { q, ac };
  }

  /**
   * Starts a real Claude Code session for a project (or for plain chats) without
   * a prompt and reports what it loaded: slash commands (built-in, custom,
   * plugin, skills), subagents and the live status of every MCP server.
   * Project configuration is only loaded when the project is trusted.
   */
  async inspect(projectId: string | null, force = false): Promise<InspectResult> {
    const ck = projectId ?? '';
    const cached = this.inspectCache.get(ck);
    if (!force && cached && Date.now() - cached.at < 120_000) return cached;
    const project = projectId ? this.store.getProject(projectId) : null;
    if (projectId && (!project || !existsSync(project.path))) throw new Error('Project folder not found');
    const trusted = project ? this.trust.isTrusted(project.path) : true;
    const cwd = project?.path ?? path.join(this.paths.scratch, '_inspect');
    mkdirSync(cwd, { recursive: true });
    const { q, ac } = this.idleQuery({
      cwd,
      env: await this.auth.childEnv(),
      settingSources: project && trusted ? ['user', 'project', 'local'] : ['user'],
      ...connectorOptions(this.store.getSettings().claudeAiConnectors),
      persistSession: false,
    });
    const result: InspectResult = { projectId, trusted, commands: [], agents: [], mcp: [], plugins: [], outputStyle: 'default', at: Date.now() };
    try {
      const init = await withTimeout(q.initializationResult(), 60_000);
      result.commands = (init.commands ?? []).map((c) => ({ name: c.name, description: c.description ?? '', argumentHint: c.argumentHint ?? '', builtin: !!c.builtin }));
      result.agents = (init.agents ?? []).map((a) => ({ name: a.name, description: a.description ?? '', model: a.model }));
      result.outputStyle = init.output_style ?? 'default';
      // MCP servers connect in the background; give them a moment to settle.
      const deadline = Date.now() + 20_000;
      let status = await withTimeout(q.mcpServerStatus(), 20_000);
      while (status.some((s) => s.status === 'pending') && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
        status = await withTimeout(q.mcpServerStatus(), 10_000);
      }
      result.mcp = status.map((s) => ({
        name: s.name,
        status: s.status,
        error: s.error,
        scope: s.scope,
        source: s.source,
        serverInfo: s.serverInfo,
        tools: (s.tools ?? []).map((t) => ({ name: t.name, description: t.description })),
      }));
      for (const s of result.mcp) {
        if (s.status === 'failed' || s.status === 'needs-auth') {
          this.diag.add({ level: s.status === 'failed' ? 'error' : 'warn', source: 'mcp', text: `MCP server "${s.name}": ${s.status}${s.error ? ` — ${s.error}` : ''}` });
        }
      }
    } catch (e) {
      result.error = friendlyError((e as Error).message);
      this.diag.add({ level: 'error', source: 'claude', text: `Could not inspect the Claude Code setup: ${result.error}` });
    } finally {
      ac.abort();
    }
    this.inspectCache.set(ck, result);
    return result;
  }

  // ----------------------------------------------------------- permissions
  answerPermission(requestId: string, decision: Decision | Decision['decision']) {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    p.resolve(typeof decision === 'string' ? { decision } : decision);
    this.emit({ kind: 'permission-resolved', conversationId: p.conversationId, requestId });
    return true;
  }

  pendingFor(conversationId: string) {
    return [...this.pending.entries()].filter(([, p]) => p.conversationId === conversationId).map(([id]) => id);
  }

  private ask(conversationId: string, signal: AbortSignal, req: Omit<PermissionRequest, 'requestId' | 'conversationId'>): Promise<Decision> {
    const requestId = randomUUID();
    const request: PermissionRequest = { ...req, requestId, conversationId };
    return new Promise<Decision>((resolve) => {
      this.pending.set(requestId, { conversationId, request, resolve });
      signal.addEventListener('abort', () => {
        if (this.pending.delete(requestId)) {
          this.emit({ kind: 'permission-resolved', conversationId, requestId });
          resolve({ decision: 'deny' });
        }
      });
      this.emit({ kind: 'permission', request });
    });
  }

  private makeCanUseTool(conversationId: string, policies: PermissionPolicies, deniedIds: Set<string>, cwd: string): CanUseTool {
    return async (toolName, input, opts) => {
      // AskUserQuestion: Claude asks the user multiple-choice questions mid-task.
      if (toolName === 'AskUserQuestion') {
        const questions = parseQuestions(input);
        if (!questions) return { behavior: 'deny', message: 'The question could not be shown.' };
        const d = await this.ask(conversationId, opts.signal, { kind: 'question', toolName, input: sanitizeInput(input), canRemember: false, questions });
        if (d.decision === 'deny' || !d.answers) {
          if (opts.toolUseID) deniedIds.add(opts.toolUseID);
          return { behavior: 'deny', message: 'The user dismissed the question without answering. Ask in plain text or continue with your best judgement.' };
        }
        const answers: Record<string, string> = {};
        for (const q of questions) {
          const a = d.answers[q.question];
          if (typeof a === 'string') answers[q.question] = a.slice(0, 4000);
        }
        return { behavior: 'allow', updatedInput: { ...input, answers } };
      }

      // ExitPlanMode: the user approves (or rejects) the plan. Never auto-approved.
      if (toolName === 'ExitPlanMode') {
        const d = await this.ask(conversationId, opts.signal, { kind: 'plan', toolName, input: sanitizeInput(input), canRemember: false });
        if (d.decision === 'deny') {
          if (opts.toolUseID) deniedIds.add(opts.toolUseID);
          const fb = d.feedback?.trim();
          return { behavior: 'deny', message: fb ? `The user wants changes to the plan before you start: ${fb.slice(0, 4000)}` : 'The user did not approve the plan. Stay in plan mode and ask what to change.' };
        }
        const mode = d.mode === 'acceptEdits' ? 'acceptEdits' : 'default';
        // only this chat leaves plan mode: approving one plan must not make every
        // other chat (and every future one) accept edits without asking
        if (this.store.getConversation(conversationId)) this.store.updateConversation(conversationId, { permissionMode: mode });
        this.emit({ kind: 'mode-changed', conversationId, mode });
        return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }] };
      }

      const policy = policies[categorize(toolName)];
      if (policy === 'allow') return { behavior: 'allow', updatedInput: input };
      if (policy === 'deny') {
        if (opts.toolUseID) deniedIds.add(opts.toolUseID);
        return { behavior: 'deny', message: `The user's permission settings block ${toolName}.` };
      }
      const d = await this.ask(conversationId, opts.signal, {
        kind: 'tool',
        toolName,
        input: sanitizeInput(input),
        reason: opts.decisionReason,
        // Claude Code also names paths inside the project (e.g. the target of `> file`)
        blockedPath: opts.blockedPath && isOutside(cwd, opts.blockedPath) ? opts.blockedPath : undefined,
        canRemember: !!opts.suggestions?.length,
      });
      if (d.decision === 'deny') {
        if (opts.toolUseID) deniedIds.add(opts.toolUseID);
        return { behavior: 'deny', message: 'The user denied this action.' } satisfies PermissionResult;
      }
      const result: PermissionResult = { behavior: 'allow', updatedInput: input };
      if (d.decision === 'allowSession' && opts.suggestions?.length) {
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

  clearChatGrants(conversationId: string) {
    this.store.deleteKv(`chatGrants:${conversationId}`);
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
    let priorAttachments: Attachment[] = [];
    if (payload.replaceFromMessageId) {
      const history = this.store.listMessages(conv.id);
      const idx = history.findIndex((m) => m.id === payload.replaceFromMessageId);
      if (idx < 0 || history[idx].role !== 'user') throw new Error('Message to replace not found');
      priorAttachments = history[idx].attachments ?? [];
      // the last answer Claude Code knows about; a failed turn in between has no uuid
      const prevAssistant = history.slice(0, idx).findLast((m) => m.role === 'assistant' && m.sdkUuid);
      if (prevAssistant?.sdkUuid && conv.sessionId) {
        resumeSessionAt = prevAssistant.sdkUuid;
        forkSession = true;
      } else {
        resume = undefined; // replacing the first turn: start fresh
      }
    }

    // may throw (file gone, too large), so it runs before anything is removed from the history
    const attachments = this.copyAttachments(conv.id, payload.attachments, priorAttachments);
    if (payload.replaceFromMessageId) this.store.truncateFrom(payload.replaceFromMessageId);
    const userMessage: ChatMessage = {
      id: randomUUID(),
      conversationId: conv.id,
      role: 'user',
      blocks: [{ type: 'text', text: payload.text }],
      attachments: attachments.length ? attachments : undefined,
      // the uuid Claude Code records for this prompt; file checkpoints are keyed by it
      sdkUuid: randomUUID(),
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

    // An imported chat without a Claude Code session behind it (claude.ai), or one
    // whose first message was replaced: Claude gets the earlier messages as text.
    const earlier = !resume && this.store.importInfo(conv.id) ? historyAsText(this.store.listMessages(conv.id).filter((m) => m.id !== userMessage.id)) : null;

    void this.runTurn(convNow, project?.path ?? null, promptText, userMessage.sdkUuid!, payload, { resume, resumeSessionAt, forkSession, earlier });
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

  /**
   * Stops every running turn and waits (bounded) until each one has saved its
   * partial answer, so quitting the app does not lose what was already streamed.
   * Claude Code processes are ended through their AbortController.
   */
  async shutdown(timeoutMs = 4000): Promise<void> {
    for (const [id, r] of this.running) {
      r.stopped = true;
      for (const p of this.pendingFor(id)) this.answerPermission(p, 'deny');
      r.abort.abort();
    }
    const until = Date.now() + timeoutMs;
    while (this.running.size && Date.now() < until) await new Promise((res) => setTimeout(res, 25));
  }

  /** Deletes what Atelier stored for a chat outside the database (attachments, scratch folder, grants). */
  private shellHistoryDir(conversationId: string) {
    return path.join(this.paths.scratch, '.shell-history', conversationId);
  }

  private shellTracker(conversationId: string, root: string) {
    let t = this.shellTrackers.get(conversationId);
    if (!t) {
      t = new ShellTracker(root, new BlobStore(this.shellHistoryDir(conversationId)));
      this.shellTrackers.set(conversationId, t);
    }
    return t;
  }

  cleanupConversation(conversationId: string) {
    this.clearChatGrants(conversationId);
    this.shellTrackers.delete(conversationId);
    for (const dir of [path.join(this.paths.attachments, conversationId), path.join(this.paths.scratch, conversationId), this.shellHistoryDir(conversationId)]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort */
      }
    }
  }

  /**
   * Restores the project files that Claude changed since the given user
   * message, using Claude Code's own file checkpoints (rewindFiles). With
   * dryRun it only reports what would change.
   */
  async rewindFiles(conversationId: string, messageId: string, dryRun: boolean): Promise<{ canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number }> {
    if (this.running.has(conversationId)) throw new Error('Stop Claude before restoring files.');
    const conv = this.store.getConversation(conversationId);
    if (!conv?.sessionId) throw new Error('This chat has no Claude Code session yet.');
    const project = conv.projectId ? this.store.getProject(conv.projectId) : null;
    if (!project || !existsSync(project.path)) throw new Error('Files can only be restored in project chats.');
    const msg = this.store.getMessage(messageId);
    if (!msg || msg.conversationId !== conversationId || msg.role !== 'user') throw new Error('This message has no checkpoint.');

    // changes made by shell commands after this message, oldest first (audit D)
    const msgs = this.store.listMessages(conversationId);
    const idx = msgs.findIndex((m) => m.id === messageId);
    const shell: ShellChange[] = msgs
      .slice(idx + 1)
      .filter((m) => m.role === 'assistant')
      .flatMap((m) => m.blocks.flatMap((b) => (b.type === 'tool' && b.changes ? b.changes : [])))
      .filter((c) => 'before' in c);
    const blobs = new BlobStore(this.shellHistoryDir(conversationId));
    const shellPlan = restoreShellChanges(project.path, blobs, shell, true);

    // changes made by Claude Code's file tools: its own checkpoints
    let cc: { canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number } = { canRewind: false, error: 'This message has no checkpoint.' };
    const runCc = async (dry: boolean) => {
      if (!msg.sdkUuid) return cc;
      const { q, ac } = this.idleQuery({
        cwd: project.path,
        env: await this.auth.childEnv(),
        resume: conv.sessionId!,
        enableFileCheckpointing: true,
        // no settings: restoring files must not run hooks or start servers
        settingSources: [],
      });
      try {
        return await withTimeout(q.rewindFiles(msg.sdkUuid, { dryRun: dry }), 60_000);
      } finally {
        ac.abort();
      }
    };
    cc = await runCc(true);

    if (!dryRun) {
      // shell changes first, then Claude Code's checkpoints: for a file Claude
      // edited and a command then deleted, the checkpoint holds the older state
      if (shellPlan.restored.length) restoreShellChanges(project.path, blobs, shell, false);
      if (cc.canRewind) cc = await runCc(false);
      this.shellTrackers.delete(conversationId); // its view of the files is stale now
    }
    const files = new Set((cc.canRewind ? cc.filesChanged ?? [] : []).map((f) => path.resolve(project.path, f)));
    for (const rel of shellPlan.restored) files.add(path.resolve(project.path, rel));
    const canRewind = cc.canRewind || shellPlan.restored.length > 0;
    const result = {
      canRewind,
      error: canRewind ? undefined : cc.error,
      filesChanged: [...files],
      insertions: cc.canRewind ? cc.insertions : 0,
      deletions: cc.canRewind ? cc.deletions : 0,
      notRestorable: shellPlan.skipped,
    };
    if (!dryRun && canRewind) {
      this.diag.add({ level: 'info', source: 'app', conversationId, text: `Restored ${files.size} file(s) to their state before a message${shellPlan.skipped.length ? ` (${shellPlan.skipped.length} could not be restored)` : ''}` });
    }
    return result;
  }


  private copyAttachments(conversationId: string, sources: string[], prior: Attachment[] = []): Attachment[] {
    if (!sources.length) return [];
    const dir = path.join(this.paths.attachments, conversationId);
    mkdirSync(dir, { recursive: true });
    return sources.map((src) => {
      // retry / edit: the chat already owns this copy, keep it and its original name
      const own = prior.find((a) => a.path === src);
      if (own && existsSync(own.path)) return own;
      if (!path.isAbsolute(src)) throw new Error('Attachments must be absolute paths');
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
    promptUuid: string,
    payload: SendPayload,
    sess: { resume?: string; resumeSessionAt?: string; forkSession: boolean; earlier: string | null },
  ) {
    const settings = this.store.getSettings();
    const isCoding = !!projectPath;
    const cwd = projectPath ?? path.join(this.paths.scratch, conv.id);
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
    const running: Running = { abort: new AbortController(), query: null, stopped: false, messageId: assistant.id, blocks };
    this.running.set(conv.id, running);
    this.emit({ kind: 'turn-start', conversationId: conv.id, messageId: assistant.id });

    let snapshotTimer: NodeJS.Timeout | null = null;
    // Only the blocks from the first changed one on are sent: in a long turn the
    // earlier ones (with up to 20 KB of tool output each) would otherwise be
    // copied to the window again for every few words of streamed text.
    let dirtyFrom = 0;
    const changed = (index: number) => {
      dirtyFrom = Math.min(dirtyFrom, Math.max(0, index));
    };
    const snapshot = (immediate = false) => {
      const fire = () => {
        snapshotTimer = null;
        const from = Math.min(dirtyFrom, blocks.length);
        dirtyFrom = blocks.length;
        this.emit({ kind: 'block-snapshot', conversationId: conv.id, messageId: assistant.id, from, blocks: structuredClone(blocks.slice(from)) });
      };
      if (immediate) {
        if (snapshotTimer) clearTimeout(snapshotTimer);
        fire();
      } else if (!snapshotTimer) snapshotTimer = setTimeout(fire, 40);
    };
    const findTool = (id: string) => blocks.find((b): b is Extract<Block, { type: 'tool' }> => b.type === 'tool' && b.id === id);

    const tracker = isCoding ? this.shellTracker(conv.id, cwd) : null;
    const shellPre: HookCallback = async (input) => {
      if (input.hook_event_name !== 'PreToolUse' || !tracker) return {};
      try {
        tracker.before(input.tool_use_id);
      } catch (e) {
        this.diag.add({ level: 'warn', source: 'app', conversationId: conv.id, text: `Could not scan the project before a command: ${(e as Error).message}` });
      }
      return {};
    };
    const shellPost: HookCallback = async (input) => {
      if ((input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') || !tracker) return {};
      try {
        const changes = tracker.after(input.tool_use_id);
        const tool = findTool(input.tool_use_id);
        if (tool && changes.length) {
          tool.changes = changes;
          changed(blocks.indexOf(tool));
          snapshot();
        }
      } catch (e) {
        this.diag.add({ level: 'warn', source: 'app', conversationId: conv.id, text: `Could not scan the project after a command: ${(e as Error).message}` });
      }
      return {};
    };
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
          changed(blocks.indexOf(tool));
          snapshot();
        }
      }
      return {};
    };

    const disallowed: string[] = [];
    const allowed: string[] = [];
    const pol = settings.policies;
    const apply = (p: typeof pol.fileEdits, names: string[]) => {
      if (p === 'deny') disallowed.push(...names);
      if (p === 'allow') allowed.push(...names);
    };
    apply(pol.fileEdits, EDIT_TOOLS);
    apply(pol.terminal, TERMINAL_TOOLS);
    apply(pol.network, NETWORK_TOOLS);
    disallowed.push(...settings.disabledConnectors.flatMap(serverRules));
    const grants = this.chatGrants(conv.id);
    allowed.push(...grants.rules);

    let endInput: () => void = () => undefined;
    let errorText: string | null = null;
    try {
      mkdirSync(cwd, { recursive: true });
      const trusted = isCoding ? await this.projectTrusted(cwd, conv.projectId) : true;
      const env = await this.auth.childEnv();
      // stopped while the trust question was open: do not start Claude Code at all
      if (running.stopped) return;
      if (isCoding && !trusted) {
        const st = this.trust.state(cwd);
        blocks.push({
          type: 'notice',
          kind: 'info',
          text:
            st.status === 'incomplete'
              ? `Restricted mode: Atelier could not check this project’s Claude Code configuration completely (${(st.incomplete ?? []).slice(0, 2).join('; ')}), so its settings, hooks, MCP servers, skills, commands and CLAUDE.md are not loaded. See Settings → Projects.`
              : 'Restricted mode: this project’s own Claude Code settings, hooks, MCP servers, skills, commands and CLAUDE.md are not loaded until you trust it.',
        });
      }

      // The prompt is sent as a streamed user message so it carries our uuid
      // (file checkpoints are keyed by it). The stream stays open until the
      // turn's result arrives, then ends so the Claude Code process exits.
      const inputDone = new Promise<void>((r) => (endInput = r));
      const userMsg: SDKUserMessage = {
        type: 'user',
        message: { role: 'user', content: prompt },
        parent_tool_use_id: null,
        uuid: promptUuid as SDKUserMessage['uuid'],
        origin: { kind: 'human' } as SDKUserMessage['origin'],
      };
      // Separate from the prompt, so a slash command stays one; it starts no turn of its own.
      const earlierMsg: SDKUserMessage | null = sess.earlier
        ? { type: 'user', message: { role: 'user', content: sess.earlier }, parent_tool_use_id: null, shouldQuery: false }
        : null;
      async function* promptStream(): AsyncGenerator<SDKUserMessage> {
        if (earlierMsg) yield earlierMsg;
        yield userMsg;
        await inputDone;
      }

      const options: Options = {
        abortController: running.abort,
        cwd,
        additionalDirectories: [...(existsSync(attachDir) ? [attachDir] : []), ...grants.dirs.filter((d) => existsSync(d))],
        env: { ...env, CLAUDE_CODE_MCP_STARTUP_WAIT_MS: String(MCP_STARTUP_WAIT_MS) },
        ...connectorOptions(settings.claudeAiConnectors),
        pathToClaudeCodeExecutable: claudeExecutablePath(),
        includePartialMessages: true,
        includeHookEvents: true,
        permissionMode: isCoding ? payload.permissionMode : 'default',
        canUseTool: this.makeCanUseTool(conv.id, pol, deniedIds, cwd),
        allowedTools: allowed.filter((t) => !INTERACTIVE_TOOLS.includes(t)),
        disallowedTools: disallowed,
        settingSources: isCoding && trusted ? ['user', 'project', 'local'] : ['user'],
        systemPrompt: isCoding ? { type: 'preset', preset: 'claude_code' } : CHAT_SYSTEM_PROMPT,
        enableFileCheckpointing: isCoding,
        hooks: isCoding
          ? {
              PreToolUse: [
                { matcher: EDIT_TOOLS.join('|'), hooks: [preHook] },
                { matcher: SHELL_TOOLS.join('|'), hooks: [shellPre] },
              ],
              PostToolUse: [
                { matcher: EDIT_TOOLS.join('|'), hooks: [postHook] },
                { matcher: SHELL_TOOLS.join('|'), hooks: [shellPost] },
              ],
              PostToolUseFailure: [{ matcher: SHELL_TOOLS.join('|'), hooks: [shellPost] }],
            }
          : undefined,
        stderr: (d) => {
          if (process.env.ATELIER_DEBUG) process.stderr.write(`[claude] ${d}`);
          const line = d.trim();
          if (line && /error|fail|warn|denied|not trusted/i.test(line)) this.diag.add({ level: /error|fail/i.test(line) ? 'error' : 'warn', source: 'claude', conversationId: conv.id, text: line.slice(0, 500) });
        },
      };
      if (!isCoding) options.tools = ['Read', 'Glob', 'Grep', 'Skill', 'AskUserQuestion', ...(pol.network === 'deny' ? [] : NETWORK_TOOLS)];
      if (payload.model) options.model = payload.model;
      if (payload.effort !== 'default') options.effort = payload.effort;
      if (sess.resume) options.resume = sess.resume;
      if (sess.resumeSessionAt) options.resumeSessionAt = sess.resumeSessionAt;
      if (sess.forkSession) options.forkSession = true;

      const q = query({ prompt: promptStream(), options });
      running.query = q;
      for await (const msg of q as AsyncIterable<SDKMessage>) {
        this.handleMessage(msg, { conv, assistant, blocks, streamedMessageIds, deniedIds, changed, snapshot, findTool, isCoding });
        if (msg.type === 'result') {
          await this.reportPluginServers(q, conv.id, (text) => {
            changed(blocks.length);
            blocks.push({ type: 'notice', kind: 'error', text });
            snapshot(true);
          });
          endInput();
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
      endInput();
      if (snapshotTimer) clearTimeout(snapshotTimer);
      this.running.delete(conv.id);
      for (const id of this.pendingFor(conv.id)) this.answerPermission(id, 'deny');
      for (const b of blocks) if (b.type === 'tool' && b.status === 'running') b.status = running.stopped ? 'error' : 'done';
      assistant.error = running.stopped ? 'Stopped' : errorText;
      if (errorText && !running.stopped) this.diag.add({ level: 'error', source: 'claude', conversationId: conv.id, text: errorText.slice(0, 500) });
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

  /** Says in the chat, once per server, when a plugin's MCP server was not available for the answer. */
  private async reportPluginServers(q: Query, conversationId: string, tell: (text: string) => void) {
    let status: Awaited<ReturnType<Query['mcpServerStatus']>>;
    try {
      status = await withTimeout(q.mcpServerStatus(), 3000);
    } catch {
      return; // only a hint: never fail a finished answer over it
    }
    for (const s of status) {
      if (s.source !== 'plugin' || (s.status !== 'failed' && s.status !== 'needs-auth' && s.status !== 'pending')) continue;
      const key = `${conversationId}\0${s.name}`;
      if (this.toldAbout.has(key)) continue;
      this.toldAbout.add(key);
      const [, plugin = s.name] = s.name.split(':');
      const why =
        s.status === 'needs-auth'
          ? 'needs you to sign in. Use the key button in Settings → MCP servers.'
          : s.status === 'pending'
            ? 'was still starting, so its tools were missing from this answer.'
            : `could not connect${s.error ? `: ${s.error.slice(0, 300)}` : '.'} Check it in Settings → Plugins.`;
      this.diag.add({ level: s.status === 'failed' ? 'error' : 'warn', source: 'plugin', conversationId, text: `Plugin server "${s.name}" ${s.status}`, detail: s.error });
      tell(`The plugin “${plugin}” ${why}`);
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
      /** marks the block at `index` (and everything after it) for the next snapshot */
      changed: (index: number) => void;
      snapshot: (immediate?: boolean) => void;
      findTool: (id: string) => Extract<Block, { type: 'tool' }> | undefined;
      isCoding: boolean;
    },
  ) {
    const { blocks, changed, snapshot } = ctx;
    const notice = (kind: Extract<Block, { type: 'notice' }>['kind'], text: string) => {
      changed(blocks.length);
      blocks.push({ type: 'notice', kind, text });
      snapshot(true);
    };
    switch (msg.type) {
      case 'system': {
        const m = msg as unknown as Record<string, unknown> & { subtype: string };
        if (m.subtype === 'init') {
          const init = msg as Extract<SDKMessage, { subtype: 'init' }>;
          if (init.session_id && init.session_id !== ctx.conv.sessionId) {
            this.store.updateConversation(ctx.conv.id, { sessionId: init.session_id });
            ctx.conv.sessionId = init.session_id;
          }
          ctx.assistant.meta = { ...(ctx.assistant.meta ?? {}), model: init.model, checkpoint: ctx.isCoding };
          for (const s of init.mcp_servers ?? []) {
            if (s.status === 'failed' || s.status === 'needs-auth') {
              this.diag.add({ level: s.status === 'failed' ? 'error' : 'warn', source: 'mcp', conversationId: ctx.conv.id, text: `MCP server "${s.name}" ${s.status}` });
            }
          }
          for (const pe of (init as { plugin_errors?: { plugin: string; type: string; message: string }[] }).plugin_errors ?? []) {
            this.diag.add({ level: 'error', source: 'plugin', conversationId: ctx.conv.id, text: `Plugin ${pe.plugin}: ${pe.message}`, detail: pe.type });
          }
        } else if (m.subtype === 'hook_response') {
          const outcome = String(m.outcome ?? '');
          const text = `${String(m.hook_event)} hook "${String(m.hook_name)}" ${outcome}${m.exit_code != null ? ` (exit ${String(m.exit_code)})` : ''}`;
          this.diag.add({
            level: outcome === 'success' ? 'info' : 'warn',
            source: 'hook',
            conversationId: ctx.conv.id,
            text,
            detail: [String(m.stdout ?? ''), String(m.stderr ?? '')].filter((x) => x.trim()).join('\n--- stderr ---\n') || undefined,
          });
          if (outcome !== 'success' && outcome !== 'cancelled') notice('hook', text);
        } else if (m.subtype === 'compact_boundary') {
          const meta = (m.compact_metadata ?? {}) as { trigger?: string; pre_tokens?: number; post_tokens?: number };
          notice('compact', `Context compacted${meta.trigger === 'auto' ? ' automatically' : ''}${meta.pre_tokens ? ` (${fmtTokens(meta.pre_tokens)}${meta.post_tokens ? ` → ${fmtTokens(meta.post_tokens)}` : ''} tokens)` : ''}.`);
        } else if (m.subtype === 'local_command_output' && typeof m.content === 'string' && m.content.trim()) {
          notice('command', m.content.trim().slice(0, 8000));
        } else if (m.subtype === 'status' && m.compact_result === 'failed') {
          notice('error', `Compaction failed${m.compact_error ? `: ${String(m.compact_error)}` : ''}.`);
        } else if (m.subtype === 'task_started' && m.is_backgrounded) {
          notice('task', `Background task started: ${String(m.description ?? m.task_id)}`);
        } else if (m.subtype === 'task_notification' && m.status !== 'completed') {
          notice('task', `Background task ${String(m.status)}: ${String(m.summary ?? '')}`.trim());
        }
        return;
      }
      case 'stream_event': {
        if (msg.parent_tool_use_id) return;
        const ev = msg.event as { type: string; message?: { id?: string }; content_block?: { type: string }; delta?: { type: string; text?: string; thinking?: string } };
        if (ev.type === 'message_start' && ev.message?.id) ctx.streamedMessageIds.add(ev.message.id);
        else if (ev.type === 'content_block_start') {
          changed(blocks.length);
          if (ev.content_block?.type === 'text') blocks.push({ type: 'text', text: '' });
          else if (ev.content_block?.type === 'thinking') blocks.push({ type: 'thinking', text: '' });
        } else if (ev.type === 'content_block_delta' && ev.delta) {
          const last = blocks[blocks.length - 1];
          if (ev.delta.type === 'text_delta' && last?.type === 'text') last.text += ev.delta.text ?? '';
          else if (ev.delta.type === 'thinking_delta' && last?.type === 'thinking') last.text += ev.delta.thinking ?? '';
          changed(blocks.length - 1);
          snapshot();
        }
        return;
      }
      case 'assistant': {
        if (msg.parent_tool_use_id) return;
        ctx.assistant.sdkUuid = msg.uuid;
        const content = (msg.message?.content ?? []) as Array<{ type: string; id?: string; name?: string; input?: unknown; text?: string; thinking?: string }>;
        changed(blocks.length);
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
          changed(blocks.indexOf(tool));
        }
        snapshot(true);
        return;
      }
      case 'result': {
        const usage = ((msg as unknown as { usage?: Record<string, unknown> }).usage ?? {}) as Record<string, unknown>;
        const modelUsage = (msg as { modelUsage?: Record<string, { contextWindow?: number }> }).modelUsage ?? {};
        const ctxWindow = Math.max(0, ...Object.values(modelUsage).map((u) => u.contextWindow ?? 0));
        ctx.assistant.meta = {
          ...(ctx.assistant.meta ?? {}),
          costUsd: msg.total_cost_usd,
          durationMs: msg.duration_ms,
          inputTokens: num(usage.input_tokens),
          outputTokens: num(usage.output_tokens),
          cacheReadTokens: num(usage.cache_read_input_tokens),
          cacheCreationTokens: num(usage.cache_creation_input_tokens),
          contextWindow: ctxWindow || undefined,
        };
        return;
      }
      default:
        return;
    }
  }
}

// ---------------------------------------------------------------- helpers

/** Claude Code loads the connectors of the signed-in claude.ai account unless it is told not to. */
function connectorOptions(enabled: boolean): Pick<Options, 'settings' | 'settingsDelivery'> {
  return enabled ? {} : { settings: { disableClaudeAiConnectors: true }, settingsDelivery: 'initialize' };
}

/**
 * Deny rules for all tools of one server. Tool names replace every character
 * outside [A-Za-z0-9_-] with "_"; for claude.ai connectors repeated underscores
 * may be merged, so both spellings are denied.
 */
export function serverRules(server: string): string[] {
  const n = server.replace(/[^A-Za-z0-9_-]/g, '_');
  return [...new Set([n, n.replace(/_+/g, '_').replace(/^_|_$/g, '')])].map((x) => `mcp__${x}`);
}

/** Longest history handed over as text (roughly 30k tokens); the newest part is kept. */
export const MAX_HISTORY_TEXT = 100_000;

/** Earlier messages of an imported chat as context for a new Claude Code session. */
export function historyAsText(messages: ChatMessage[]): string | null {
  const parts = messages
    .map((m) => ({ who: m.role === 'user' ? 'User' : 'Claude', text: m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n\n').trim() }))
    .filter((p) => p.text)
    .map((p) => `${p.who}:\n${p.text}`);
  if (!parts.length) return null;
  let text = parts.join('\n\n');
  if (text.length > MAX_HISTORY_TEXT) text = `[older messages left out]\n…${text.slice(-MAX_HISTORY_TEXT)}`;
  return `This chat was started in another Claude app. These are its earlier messages, as context for what the user writes next. Files that were attached there are not available here.\n\n<earlier_conversation>\n${text}\n</earlier_conversation>`;
}

export function categorize(toolName: string): keyof PermissionPolicies {
  if (EDIT_TOOLS.includes(toolName)) return 'fileEdits';
  if (TERMINAL_TOOLS.includes(toolName)) return 'terminal';
  if (NETWORK_TOOLS.includes(toolName)) return 'network';
  return 'other';
}

/** Validates AskUserQuestion input into the shape the UI renders. */
export function parseQuestions(input: Record<string, unknown>): Question[] | null {
  const raw = input.questions;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 8) return null;
  const out: Question[] = [];
  for (const q of raw) {
    const o = q as Record<string, unknown>;
    if (typeof o.question !== 'string' || !Array.isArray(o.options)) return null;
    out.push({
      question: o.question.slice(0, 2000),
      header: typeof o.header === 'string' ? o.header.slice(0, 40) : '',
      multiSelect: o.multiSelect === true,
      options: o.options.slice(0, 10).map((op) => {
        const x = op as Record<string, unknown>;
        return { label: String(x.label ?? '').slice(0, 200), description: String(x.description ?? '').slice(0, 1000), preview: typeof x.preview === 'string' ? x.preview.slice(0, 20_000) : undefined };
      }),
    });
  }
  return out;
}

function num(v: unknown) {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function fmtTokens(n: number) {
  return n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Claude Code did not answer within ${Math.round(ms / 1000)} s`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export function makeTitle(text: string) {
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

export function relPath(cwd: string, abs: string) {
  const r = path.relative(cwd, abs);
  return (r.startsWith('..') ? abs : r).split(path.sep).join('/');
}

export function isOutside(root: string, file: string) {
  const r = path.relative(root, path.resolve(root, file));
  return r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r);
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

export function makeChange(rel: string, beforeText: string | null, afterText: string | null): FileChange | null {
  if (beforeText === afterText) return null;
  const kind: FileChange['kind'] = beforeText === null ? 'added' : afterText === null ? 'deleted' : 'modified';
  const patch = createTwoFilesPatch(`a/${rel}`, `b/${rel}`, beforeText ?? '', afterText ?? '', '', '', { context: 3 });
  let additions = 0;
  let deletions = 0;
  // count only inside the hunks: a removed SQL comment ("-- x") looks like a "---" header
  const body = patch.indexOf('\n@@');
  for (const line of body < 0 ? [] : patch.slice(body + 1).split('\n')) {
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { path: rel, kind, diff: truncate(patch, 120_000), additions, deletions };
}

export function toolResultText(content: unknown): string {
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

export function truncate(s: string, max = MAX_RESULT) {
  return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more characters)` : s;
}

export function sanitizeInput(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = typeof v === 'string' ? truncate(v) : v;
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
