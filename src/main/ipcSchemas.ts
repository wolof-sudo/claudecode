// zod schemas for every IPC argument. Kept separate from main.ts so they can be
// unit-tested without Electron. Every string has a length limit, every enum is
// closed, and nothing accepts arbitrary objects.
import { z } from 'zod';
import { HOOK_EVENT_NAMES } from '../shared/types.js';

export const none = z.undefined().or(z.null());
export const id = z.string().uuid();
export const policy = z.enum(['allow', 'ask', 'deny']);
export const effort = z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']);
/** bypassPermissions / dontAsk / auto can never be chosen from the UI. */
export const permMode = z.enum(['default', 'acceptEdits', 'plan']);

const name = z.string().min(1).max(64);
const line = (max: number) => z.string().max(max).refine((s) => !/[\r\n\0]/.test(s), 'must be a single line');
const extScope = z.enum(['user', 'project']);
const settingsScope = z.enum(['user', 'project', 'local']);
const projectId = id.nullable();

/** A server as Claude Code names it: also "plugin:github:github" and "claude.ai Slack". Never starts with "-". */
const liveServerName = z.string().max(200).regex(/^[\p{L}\p{N}][^\p{Cc}]*$/u);

export const settingsPatch = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    sendWithEnter: z.boolean(),
    model: z.string().max(200).nullable(),
    effort,
    permissionMode: permMode,
    policies: z.object({ fileEdits: policy, terminal: policy, network: policy, other: policy }),
    authMode: z.enum(['subscription', 'apiKey']),
    sidebarCollapsed: z.boolean(),
    notifications: z.boolean(),
    claudeAiConnectors: z.boolean(),
    disabledConnectors: z.array(liveServerName).max(200),
    mascotMotion: z.enum(['system', 'full', 'off']),
  })
  .partial()
  .strict();

export const sendPayload = z
  .object({
    conversationId: id,
    text: z.string().max(500_000),
    attachments: z.array(z.string().min(1).max(2000)).max(20),
    model: z.string().max(200).nullable(),
    effort,
    permissionMode: permMode,
    replaceFromMessageId: id.optional(),
  })
  .strict();

/** An image or file pasted from the clipboard that has no path on disk (e.g. a screenshot). */
export const pastedFile = z
  .object({
    name: z.string().min(1).max(255),
    data: z.instanceof(Uint8Array).refine((d) => d.byteLength > 0 && d.byteLength <= 50 * 1024 * 1024, 'must be 1 byte to 50 MB'),
  })
  .strict();

export const conversationPatch = z
  .object({ title: z.string().min(1).max(200), starred: z.boolean(), permissionMode: permMode.nullable() })
  .partial()
  .strict();

export const permissionAnswer = z
  .object({
    requestId: id,
    decision: z.enum(['allow', 'allowSession', 'deny']),
    answers: z.record(z.string().max(2000), z.string().max(4000)).optional(),
    mode: z.enum(['default', 'acceptEdits']).optional(),
    feedback: z.string().max(4000).optional(),
  })
  .strict();

export const skillInput = z
  .object({
    projectId,
    scope: extScope,
    name,
    description: line(1024),
    allowedTools: line(1000),
    model: line(200),
    body: z.string().max(400_000),
    replaces: name.optional(),
  })
  .strict();

export const agentInput = z
  .object({
    projectId,
    scope: extScope,
    name,
    description: line(1024),
    tools: line(1000),
    model: line(200),
    body: z.string().max(400_000),
    replaces: name.optional(),
  })
  .strict();

export const commandInput = z
  .object({
    projectId,
    scope: extScope,
    name,
    description: line(1024),
    argumentHint: line(200),
    allowedTools: line(1000),
    model: line(200),
    body: z.string().max(400_000),
    replaces: name.optional(),
  })
  .strict();

export const extDelete = z.object({ projectId, kind: z.enum(['skill', 'agent', 'command']), scope: extScope, name }).strict();

export const hookEntry = z
  .object({
    event: z.enum(HOOK_EVENT_NAMES),
    matcher: line(500),
    type: z.literal('command'),
    command: z.string().min(1).max(8000).refine((s) => !s.includes('\0'), 'invalid command'),
    timeout: z.number().int().min(1).max(3600).nullable(),
  })
  .strict();

export const hooksQuery = z.object({ projectId, scope: settingsScope }).strict();
export const hooksWrite = z.object({ projectId, scope: settingsScope, hooks: z.array(hookEntry).max(200) }).strict();

const kvRecord = (keyMax: number, valMax: number) => z.record(z.string().min(1).max(keyMax), z.string().max(valMax)).refine((r) => Object.keys(r).length <= 100, 'too many entries');

export const mcpInput = z
  .object({
    projectId,
    server: z
      .object({
        name,
        scope: z.enum(['user', 'local', 'project']),
        type: z.enum(['stdio', 'http', 'sse']),
        command: line(2000),
        args: z.array(z.string().max(4000)).max(100),
        url: line(2000),
        env: kvRecord(100, 8000),
        headers: kvRecord(100, 8000),
        replaces: name.optional(),
      })
      .strict(),
  })
  .strict();

export const mcpRef = z.object({ projectId, scope: z.enum(['user', 'local', 'project']), name }).strict();
export const mcpNameRef = z.object({ projectId, name: liveServerName }).strict();

const pluginId = z.string().min(1).max(260).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/);
const pluginScope = z.enum(['user', 'project', 'local']);

export const pluginInstall = z.object({ projectId, id: pluginId, scope: pluginScope }).strict();
export const pluginToggle = z.object({ projectId, id: pluginId, scope: pluginScope, enabled: z.boolean() }).strict();
export const pluginVariable = z.object({ name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/), value: line(8000) }).strict();
export const pluginRef = z.object({ projectId, id: pluginId }).strict();
export const marketAdd = z.object({ projectId, source: line(2000).refine((s) => !s.trim().startsWith('-'), 'invalid source'), scope: pluginScope }).strict();
export const marketRef = z.object({ projectId, name: z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/).nullable() }).strict();

export const inspectQuery = z.object({ projectId, force: z.boolean() }).strict();
export const rewindQuery = z.object({ conversationId: id, messageId: id, dryRun: z.boolean() }).strict();
