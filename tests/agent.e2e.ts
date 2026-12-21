// End-to-end test of the main-process agent layer, run inside Electron:
// real Agent SDK + real Claude Code binary, mock model server (tests/mock-anthropic.mjs).
import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, ChatMessage } from '../src/shared/types';
import { AgentManager } from '../src/main/agent';
import { Auth } from '../src/main/auth';
import { Store } from '../src/main/db';

const results: { name: string; ok: boolean; info?: string }[] = [];
const check = (name: string, ok: boolean, info?: string) => {
  results.push({ name, ok, info });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`);
};

app.whenReady().then(async () => {
  const root = path.join(realpathSync.native(os.tmpdir()), `atelier-e2e-${Date.now()}`);
  const proj = path.join(root, 'project');
  mkdirSync(proj, { recursive: true });
  const store = new Store(path.join(root, 'test.sqlite'));
  const auth = new Auth(store, '0.0.0-test');
  const events: AgentEvent[] = [];
  const waiters: Array<(e: AgentEvent) => boolean> = [];
  const agent = new AgentManager(
    store,
    auth,
    (e) => {
      events.push(e);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i](e)) waiters.splice(i, 1);
    },
    { scratch: path.join(root, 'chats'), attachments: path.join(root, 'att') },
  );
  const waitFor = <K extends AgentEvent['kind']>(kind: K, convId: string, ms = 90_000) =>
    new Promise<Extract<AgentEvent, { kind: K }>>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${kind}`)), ms);
      waiters.push((e) => {
        const cid = e.kind === 'permission' ? e.request.conversationId : (e as { conversationId?: string }).conversationId;
        if (e.kind === kind && cid === convId) {
          clearTimeout(t);
          resolve(e as Extract<AgentEvent, { kind: K }>);
          return true;
        }
        return false;
      });
    });
  const textOf = (m: ChatMessage) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('');
  const base = { attachments: [] as string[], model: null, effort: 'default' as const, permissionMode: 'default' as const };

  try {
    // auth with an API key (encrypted via safeStorage)
    store.saveSettings({ ...store.getSettings(), authMode: 'apiKey' });
    if (process.platform === 'linux' && !(await safeStorage.isAsyncEncryptionAvailable())) safeStorage.setUsePlainTextEncryption(true);
    await auth.setApiKey('sk-ant-test-000000000000000000000000');
    const env = await auth.childEnv();
    check('child env gets a relay token, never the real key (audit C)', env.ANTHROPIC_API_KEY?.startsWith('atelier-relay-') === true && !JSON.stringify(env).includes('sk-ant-test') && env.ANTHROPIC_BASE_URL?.startsWith('http://127.0.0.1:') === true);
    check('API key is stored encrypted', !(store.getKv('apiKey.encrypted') ?? '').includes('sk-ant'));
    const st = await auth.status();
    check('auth status (api key mode)', st.loggedIn && st.method === 'api_key', JSON.stringify({ ...st, cliVersion: st.cliVersion }));

    const probe = await agent.probe(true);
    check('probe returns models without a prompt', probe.models.length > 0, probe.error ?? probe.models.map((m) => m.value).join(','));

    // 1. plain chat
    const chat = store.createConversation(null);
    await agent.send({ ...base, conversationId: chat.id, text: 'hello there' });
    let end = await waitFor('turn-end', chat.id);
    check('chat: streamed reply', textOf(end.message).includes('Mock reply') && !end.message.error, end.message.error ?? textOf(end.message).slice(0, 60));
    check('chat: session id stored', !!store.getConversation(chat.id)?.sessionId);
    check('chat: title generated', store.getConversation(chat.id)?.title === 'hello there');
    check('chat: snapshots streamed', events.some((e) => e.kind === 'block-snapshot' && e.conversationId === chat.id));

    // 2. coding: Write needs permission -> allow
    const p = store.upsertProject(proj, 'project');
    const code = store.createConversation(p.id);
    await agent.send({ ...base, conversationId: code.id, text: 'MAKE_FILE please' });
    let perm = await waitFor('permission', code.id);
    check('write: permission requested', perm.request.toolName === 'Write', perm.request.toolName);
    agent.answerPermission(perm.request.requestId, 'allow');
    end = await waitFor('turn-end', code.id);
    const f = path.join(proj, 'notes', 'hello.txt');
    const tool = end.message.blocks.find((b) => b.type === 'tool');
    check('write: file really created', existsSync(f) && readFileSync(f, 'utf8') === 'hello from the agent\n');
    check('write: change tracked as added', tool?.type === 'tool' && tool.change?.kind === 'added' && tool.change.additions === 1, JSON.stringify(tool?.type === 'tool' ? tool.change : null)?.slice(0, 120));
    const sid = store.getConversation(code.id)?.sessionId;

    // 3. command denied
    await agent.send({ ...base, conversationId: code.id, text: 'RUN_CMD now' });
    perm = await waitFor('permission', code.id);
    check('bash: permission requested', perm.request.toolName === 'Bash' && String(perm.request.input.command).includes('mock-output'));
    agent.answerPermission(perm.request.requestId, 'deny');
    end = await waitFor('turn-end', code.id);
    const denied = end.message.blocks.find((b) => b.type === 'tool');
    check('bash: denied is recorded', denied?.type === 'tool' && denied.status === 'denied', denied?.type === 'tool' ? denied.status : 'none');
    check('session continued (same session id)', store.getConversation(code.id)?.sessionId === sid);

    // 4. command allowed
    await agent.send({ ...base, conversationId: code.id, text: 'RUN_CMD again' });
    perm = await waitFor('permission', code.id);
    agent.answerPermission(perm.request.requestId, 'allow');
    end = await waitFor('turn-end', code.id);
    const ran = end.message.blocks.find((b) => b.type === 'tool');
    check('bash: real command output', ran?.type === 'tool' && ran.status === 'done' && (ran.result ?? '').includes('mock-output'), ran?.type === 'tool' ? ran.result : '');

    // 5. acceptEdits: no prompt for edits, diff recorded
    const before = events.filter((e) => e.kind === 'permission').length;
    await agent.send({ ...base, permissionMode: 'acceptEdits', conversationId: code.id, text: 'EDIT_FILE now' });
    end = await waitFor('turn-end', code.id);
    const ed = end.message.blocks.find((b) => b.type === 'tool');
    check('acceptEdits: no permission prompt', events.filter((e) => e.kind === 'permission').length === before);
    check('edit: file really changed', readFileSync(f, 'utf8') === 'hello, edited by the agent\n');
    check('edit: diff recorded', ed?.type === 'tool' && ed.change?.kind === 'modified' && ed.change.diff.includes('+hello, edited by the agent'));

    // 6. stop while waiting for permission
    await agent.send({ ...base, conversationId: code.id, text: 'RUN_CMD then stop' });
    await waitFor('permission', code.id);
    agent.stop(code.id);
    end = await waitFor('turn-end', code.id);
    check('stop: turn ends', end.message.error != null, end.message.error ?? '');
    check('stop: no pending permission left', agent.pendingFor(code.id).length === 0);

    // 7. regenerate the first chat turn (fork / restart)
    const msgs = store.listMessages(chat.id);
    const firstUser = msgs.find((m) => m.role === 'user')!;
    await agent.send({ ...base, conversationId: chat.id, text: 'hello again (edited)', replaceFromMessageId: firstUser.id });
    end = await waitFor('turn-end', chat.id);
    const after = store.listMessages(chat.id);
    check('edit+resend: history replaced', after.length === 2 && textOf(after[0]) === 'hello again (edited)' && textOf(end.message).includes('hello again'), `${after.length} messages`);

    // 8. second turn in chat, then regenerate it (forks at previous assistant uuid)
    await agent.send({ ...base, conversationId: chat.id, text: 'second question' });
    await waitFor('turn-end', chat.id);
    const m2 = store.listMessages(chat.id);
    const lastUser = [...m2].reverse().find((m) => m.role === 'user')!;
    const prevSid = store.getConversation(chat.id)?.sessionId;
    await agent.send({ ...base, conversationId: chat.id, text: 'second question', replaceFromMessageId: lastUser.id });
    end = await waitFor('turn-end', chat.id);
    const m3 = store.listMessages(chat.id);
    check('regenerate: forked session', !end.message.error && m3.length === 4 && store.getConversation(chat.id)?.sessionId !== prevSid, `${end.message.error ?? ''} msgs=${m3.length}`);

    // 9. persistence
    store.close();
    const reopened = new Store(path.join(root, 'test.sqlite'));
    check('persistence: messages survive reopen', reopened.listMessages(code.id).length === 10, String(reopened.listMessages(code.id).length));
    check('search finds content', reopened.searchConversations('second question').length === 1);
    reopened.close();
  } catch (e) {
    check('unexpected error', false, (e as Error).stack);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    /* Windows: Claude Code may still hold a file for a moment */
  }
  app.exit(failed ? 1 : 0);
});
