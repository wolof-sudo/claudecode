// Feature integration tests: real Agent SDK + real Claude Code binary, mock model
// (tests/mock-anthropic.mjs), temp HOME (tests/run-e2e.mjs). Nothing here is
// mocked on the Claude Code side: commands, skills, agents, hooks, MCP servers,
// plugins and checkpoints are what the real binary loads and does.
//   node tests/run-e2e.mjs features
import { app, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AgentEvent, PermissionRequest } from '../src/shared/types';
import { AgentManager } from '../src/main/agent';
import { Auth } from '../src/main/auth';
import { Store } from '../src/main/db';
import { runClaude } from '../src/main/claudeBinary';
import { userConfigDir } from '../src/main/claudeConfig';
import { History } from '../src/main/history';
import { sessionFile } from '../src/main/transcripts';
import { fingerprintProject } from '../src/main/trust';
import { PluginManager } from '../src/main/plugins';

const results: { name: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean, info?: string) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? `  — ${info}` : ''}`);
};
const only = process.env.FEATURES_ONLY ? new Set(process.env.FEATURES_ONLY.split(',')) : null;
const want = (id: string) => !only || only.has(id);

function write(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

app.whenReady().then(async () => {
  const root = path.join(realpathSync.native(os.tmpdir()), `atelier-features-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  const store = new Store(path.join(root, 'test.sqlite'));
  const auth = new Auth(store, '0.0.0-features');
  const events: AgentEvent[] = [];
  const waiters: Array<(e: AgentEvent) => boolean> = [];
  const emit = (e: AgentEvent) => {
    events.push(e);
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i](e)) waiters.splice(i, 1);
  };
  let trustAnswer = false;
  let trustAsked = 0;
  const agent = new AgentManager(store, auth, emit, { scratch: path.join(root, 'chats'), attachments: path.join(root, 'att') }, async () => {
    trustAsked++;
    return trustAnswer;
  });
  const convOf = (e: AgentEvent) => (e.kind === 'permission' ? e.request.conversationId : (e as { conversationId?: string }).conversationId);
  const next = (convId: string, ms = 120_000) =>
    new Promise<AgentEvent>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      waiters.push((e) => {
        if (convOf(e) === convId && (e.kind === 'permission' || e.kind === 'turn-end')) {
          clearTimeout(t);
          resolve(e);
          return true;
        }
        return false;
      });
    });
  type Answer = (r: PermissionRequest) => Parameters<AgentManager['answerPermission']>[1];
  const untilEnd = async (convId: string, answer: Answer = () => 'allow') => {
    const prompts: PermissionRequest[] = [];
    for (;;) {
      const e = await next(convId);
      if (e.kind === 'turn-end') return { end: e, prompts };
      if (e.kind === 'permission') {
        prompts.push(e.request);
        agent.answerPermission(e.request.requestId, answer(e.request));
      }
    }
  };
  const textOf = (e: AgentEvent) => (e.kind === 'turn-end' ? e.message.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('') : '');
  const toolOf = (e: AgentEvent, name: string) => (e.kind === 'turn-end' ? e.message.blocks.find((b) => b.type === 'tool' && b.name === name) : undefined);
  const base = { attachments: [] as string[], model: null, effort: 'default' as const, permissionMode: 'default' as const };
  const node = 'node';
  const echoServer = path.resolve('tests/fixtures/mcp-echo.mjs');

  try {
    store.saveSettings({ ...store.getSettings(), authMode: 'apiKey' });
    if (process.platform === 'linux' && !(await safeStorage.isAsyncEncryptionAvailable())) safeStorage.setUsePlainTextEncryption(true);
    await auth.setApiKey('sk-ant-test-000000000000000000000000');

    // ---------------------------------------------------------------- project with a full Claude Code setup
    const proj = path.join(root, 'proj');
    const hookMarker = path.join(root, 'HOOK_RAN');
    write(path.join(proj, '.claude', 'commands', 'hi.md'), '---\ndescription: Says hi\nargument-hint: [name]\n---\nSay CMDEXPANDED $ARGUMENTS\n');
    write(path.join(proj, '.claude', 'agents', 'reviewer.md'), '---\nname: reviewer\ndescription: Reviews code carefully\ntools: Read, Grep\n---\nYou review code.\n');
    write(path.join(proj, '.claude', 'skills', 'greet', 'SKILL.md'), '---\nname: greet\ndescription: Greets people politely\n---\nSay hello.\n');
    write(
      path.join(proj, '.claude', 'settings.json'),
      JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: `node -e "require('fs').writeFileSync(process.argv[1],'x');console.log('hook-stdout')" "${hookMarker.replace(/\\/g, '/')}"` }] }] } }),
    );
    write(
      path.join(proj, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          echo: { command: node, args: [echoServer] },
          broken: { command: node, args: ['-e', 'process.exit(3)'] },
        },
      }),
    );
    // Claude Code asks before starting project .mcp.json servers in interactive use;
    // in SDK mode it starts them once the project settings are loaded (verified).
    const p = store.upsertProject(proj, 'proj');

    if (want('robust')) {
      const att = path.join(root, 'report.txt');
      write(att, 'numbers');
      const c = store.createConversation(null);
      const first = await agent.send({ ...base, conversationId: c.id, text: 'with a file', attachments: [att] });
      const end1 = await untilEnd(c.id);
      // the window keeps its copy up to date from partial snapshots only
      let copy: unknown[] = [];
      let sent = 0;
      for (const e of events) if (e.kind === 'block-snapshot' && e.conversationId === c.id) ((copy = [...copy.slice(0, e.from), ...e.blocks]), sent++);
      check('R6 partial snapshots add up to the full answer', sent > 0 && end1.end.kind === 'turn-end' && JSON.stringify(copy) === JSON.stringify(end1.end.message.blocks), `snapshots=${sent}`);

      const stored = first.userMessage.attachments![0];
      const again = await agent.send({ ...base, conversationId: c.id, text: 'with a file', attachments: [stored.path], replaceFromMessageId: first.userMessage.id });
      await untilEnd(c.id);
      check('R7 retry keeps the attachment name and does not copy it again', again.userMessage.attachments![0].name === 'report.txt' && again.userMessage.attachments![0].path === stored.path, again.userMessage.attachments![0].name);

      const before = store.listMessages(c.id).length;
      const failed = await agent
        .send({ ...base, conversationId: c.id, text: 'edited', attachments: [path.join(root, 'gone.txt')], replaceFromMessageId: again.userMessage.id })
        .then(() => 'sent', () => 'refused');
      check('R8 an edit that cannot be sent leaves the history alone', failed === 'refused' && store.listMessages(c.id).length === before, `${before} -> ${store.listMessages(c.id).length}`);

      // Claude Code cannot be started: the chat must end with an error instead of "working" forever
      const childEnv = auth.childEnv.bind(auth);
      auth.childEnv = async () => {
        throw new Error('relay down');
      };
      const c2 = store.createConversation(null);
      const ended = untilEnd(c2.id);
      await agent.send({ ...base, conversationId: c2.id, text: 'hi' });
      const e2 = (await ended).end;
      auth.childEnv = childEnv;
      check('R9 a failed start ends the turn with an error', e2.kind === 'turn-end' && /relay down/.test(e2.message.error ?? '') && !agent.isRunning(c2.id));
      await agent.send({ ...base, conversationId: c2.id, text: 'hi again' });
      check('R10 the chat works again afterwards', textOf((await untilEnd(c2.id)).end).includes('hi again'));
    }

    if (want('trust')) {
      // T1: untrusted → nothing of the project is loaded
      const i0 = await agent.inspect(p.id, true);
      const names0 = i0.commands.map((c) => c.name);
      check(
        'T1 untrusted project: no project commands, skills, agents or MCP servers are loaded',
        !i0.trusted && !names0.includes('hi') && !names0.includes('greet') && !i0.agents.some((a) => a.name === 'reviewer') && !i0.mcp.some((m) => m.name === 'echo'),
        `trusted=${i0.trusted} commands=${names0.length} mcp=${i0.mcp.map((m) => m.name).join(',') || '-'}${i0.error ? ` error=${i0.error}` : ''}`,
      );
      // T2: a chat in the untrusted project asks once, declining keeps hooks off
      trustAnswer = false;
      const c = store.createConversation(p.id);
      await agent.send({ ...base, conversationId: c.id, text: 'hello' });
      await untilEnd(c.id);
      await agent.send({ ...base, conversationId: c.id, text: 'hello again' });
      await untilEnd(c.id);
      check('T2 declining trust: asked once per configuration, hook did not run', trustAsked === 1 && !existsSync(hookMarker), `asked=${trustAsked} hookRan=${existsSync(hookMarker)}`);
      check('T3 trust state visible: untrusted', agent.trust.state(proj).status === 'untrusted');
    }

    // grant trust for the rest (what the Settings button does after the native dialog)
    agent.trust.grant(proj, fingerprintProject(proj).hash!);
    agent.invalidateInspect();

    if (want('inspect')) {
      const i1 = await agent.inspect(p.id, true);
      const names = i1.commands.map((c) => c.name);
      check('I1 trusted: project slash command is listed with its argument hint', i1.commands.some((c) => c.name === 'hi' && c.argumentHint.includes('name')), names.filter((n) => !i1.commands.find((c) => c.name === n)?.builtin).join(','));
      check('I2 trusted: project skill is listed as a command', names.includes('greet'));
      check('I3 trusted: project subagent is listed', i1.agents.some((a) => a.name === 'reviewer'), i1.agents.map((a) => a.name).join(','));
      const echo = i1.mcp.find((m) => m.name === 'echo');
      check('I4 MCP stdio server connects and lists its tools', echo?.status === 'connected' && echo.tools.some((t) => t.name === 'ping'), JSON.stringify(echo ?? null).slice(0, 160));
      const broken = i1.mcp.find((m) => m.name === 'broken');
      check('I5 a failing MCP server is reported as failed', broken?.status === 'failed', broken?.status);
      check('I6 the failure is in diagnostics', agent.diag.list().some((d) => d.source === 'mcp' && d.text.includes('broken')));
    }

    if (want('slash')) {
      const c = store.createConversation(p.id);
      await agent.send({ ...base, conversationId: c.id, text: '/hi Bob' });
      const r = await untilEnd(c.id);
      check('S1 a custom slash command is expanded by Claude Code', textOf(r.end).includes('CMDEXPANDED Bob'), textOf(r.end).slice(0, 120));
      check('S2 project hook ran after trust', existsSync(hookMarker));
      check('S3 hook run is reported in diagnostics', agent.diag.list().some((d) => d.source === 'hook'), agent.diag.list().filter((d) => d.source === 'hook').map((d) => d.text).join(' | ').slice(0, 160));
    }

    if (want('mcp')) {
      const c = store.createConversation(p.id);
      await agent.send({ ...base, conversationId: c.id, text: 'MCP_CALL' });
      const r = await untilEnd(c.id);
      const t = toolOf(r.end, 'mcp__echo__ping');
      check('M1 the model can call an MCP tool, with a permission prompt first', r.prompts.length >= 1 && t?.type === 'tool' && (t.result ?? '').includes('pong-from-mcp'), `prompts=${r.prompts.length} result=${t?.type === 'tool' ? t.result?.slice(0, 60) : '-'}`);
    }

    if (want('question')) {
      const c = store.createConversation(null);
      await agent.send({ ...base, conversationId: c.id, text: 'ASK_Q' });
      const r = await untilEnd(c.id, (q) => (q.kind === 'question' ? { decision: 'allow', answers: { 'Which color?': 'Blue' } } : 'allow'));
      const q = r.prompts.find((x) => x.kind === 'question');
      check('Q1 AskUserQuestion reaches the user as a question card', !!q && q.questions?.[0]?.options.length === 2, q ? JSON.stringify(q.questions).slice(0, 100) : 'no question');
      check('Q2 the answer goes back to Claude', textOf(r.end).includes('Blue'), textOf(r.end).slice(0, 160));
    }

    if (want('plan')) {
      const c = store.createConversation(p.id);
      await agent.send({ ...base, permissionMode: 'plan', conversationId: c.id, text: 'PLAN_EXIT' });
      const r1 = await untilEnd(c.id, (q) => (q.kind === 'plan' ? { decision: 'deny', feedback: 'Use a different file name' } : 'allow'));
      check('P1 ExitPlanMode asks the user (never auto-approved)', r1.prompts.some((x) => x.kind === 'plan'));
      check('P2 "keep planning" sends the feedback to Claude', textOf(r1.end).includes('different file name'), textOf(r1.end).slice(0, 120));
      check('P3 mode stays plan after rejecting', store.getSettings().permissionMode !== 'acceptEdits');
      events.length = 0;
      await agent.send({ ...base, permissionMode: 'plan', conversationId: c.id, text: 'PLAN_EXIT' });
      const r2 = await untilEnd(c.id, (q) => (q.kind === 'plan' ? { decision: 'allow', mode: 'acceptEdits' } : 'allow'));
      const mode = store.getConversation(c.id)?.permissionMode;
      check('P4 approving switches this chat to the chosen mode, not the default for all chats', mode === 'acceptEdits' && store.getSettings().permissionMode === 'default' && events.some((e) => e.kind === 'mode-changed'), `chat=${mode} default=${store.getSettings().permissionMode}`);
      check('P5 approved plan turn ends normally', !r2.end.message.error, r2.end.message.error ?? '');
      store.saveSettings({ ...store.getSettings(), permissionMode: 'default' });
    }

    if (want('rewind')) {
      const clean = path.join(root, 'clean');
      mkdirSync(clean, { recursive: true });
      const pc = store.upsertProject(clean, 'clean');
      const c = store.createConversation(pc.id);
      await agent.send({ ...base, permissionMode: 'acceptEdits', conversationId: c.id, text: 'MAKE_FILE' });
      await untilEnd(c.id);
      const file = path.join(clean, 'notes', 'hello.txt');
      const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const { userMessage } = await agent.send({ ...base, permissionMode: 'acceptEdits', conversationId: c.id, text: 'EDIT_FILE' });
      await untilEnd(c.id);
      const edited = readFileSync(file, 'utf8');
      const dry = await agent.rewindFiles(c.id, userMessage.id, true);
      check('R1 dry run lists the edited file', dry.canRewind && (dry.filesChanged ?? []).some((f) => f.endsWith('hello.txt')), JSON.stringify(dry).slice(0, 160));
      check('R2 dry run changes nothing', readFileSync(file, 'utf8') === edited);
      const real = await agent.rewindFiles(c.id, userMessage.id, false);
      check('R3 restore puts the file back to before the message', real.canRewind && readFileSync(file, 'utf8') === before && before !== edited, JSON.stringify(readFileSync(file, 'utf8')));

      // shell changes (audit D): a move through a terminal command is tracked and can be undone
      const moved = path.join(clean, 'notes', 'moved.txt');
      const { userMessage: mv } = await agent.send({ ...base, conversationId: c.id, text: 'MOVE_CMD' });
      const rm = await untilEnd(c.id);
      const mt = rm.end.message.blocks.find((b) => b.type === 'tool');
      const mch = mt?.type === 'tool' ? (mt.changes ?? []).map((x) => `${x.kind}:${x.path}${x.renamedFrom ? `<${x.renamedFrom}` : ''}`) : [];
      check('R4 a file moved by a shell command shows up as a move', existsSync(moved) && mch.includes('added:notes/moved.txt<notes/hello.txt') && mch.includes('deleted:notes/hello.txt'), JSON.stringify(mch));
      const back = await agent.rewindFiles(c.id, mv.id, false);
      check('R5 restoring undoes the shell move', back.canRewind && !existsSync(moved) && readFileSync(file, 'utf8') === before, JSON.stringify(back).slice(0, 160));
    }

    if (want('parallel')) {
      const a = store.createConversation(null);
      const b = store.createConversation(null);
      await Promise.all([agent.send({ ...base, conversationId: a.id, text: 'first-parallel' }), agent.send({ ...base, conversationId: b.id, text: 'second-parallel' })]);
      const [ra, rb] = await Promise.all([untilEnd(a.id), untilEnd(b.id)]);
      check('X1 two chats run at the same time without mixing answers', textOf(ra.end).includes('first-parallel') && textOf(rb.end).includes('second-parallel'));
    }

    if (want('shutdown')) {
      // quitting while a turn waits for permission: the turn ends, its answer is saved, nothing keeps running
      const dir = path.join(root, 'shutdown');
      mkdirSync(dir, { recursive: true });
      const ps = store.upsertProject(dir, 'shutdown');
      const c = store.createConversation(ps.id);
      await agent.send({ ...base, conversationId: c.id, text: 'NODE_CMD' });
      const first = await next(c.id);
      const endP = next(c.id);
      const t0 = Date.now();
      await agent.shutdown(8000);
      const end = await endP;
      const saved = store.listMessages(c.id).filter((m) => m.role === 'assistant');
      check(
        'Q1 quitting stops a waiting turn and saves its answer',
        first.kind === 'permission' && end.kind === 'turn-end' && agent.runningIds().length === 0 && saved.length === 1 && saved[0].error === 'Stopped',
        `first=${first.kind} running=${agent.runningIds().length} saved=${saved.length} error=${saved[0]?.error} ms=${Date.now() - t0}`,
      );
    }

    if (want('restart')) {
      const c = store.createConversation(null);
      await agent.send({ ...base, conversationId: c.id, text: 'before restart' });
      await untilEnd(c.id);
      const sid = store.getConversation(c.id)?.sessionId;
      // a new manager on the same database = app restart
      const agent2 = new AgentManager(store, auth, emit, { scratch: path.join(root, 'chats'), attachments: path.join(root, 'att') });
      await agent2.send({ ...base, conversationId: c.id, text: 'after restart' });
      const r = await (async () => {
        for (;;) {
          const e = await next(c.id);
          if (e.kind === 'turn-end') return e;
          if (e.kind === 'permission') agent2.answerPermission(e.request.requestId, 'allow');
        }
      })();
      check('X2 session resumes after a restart', !!sid && store.getConversation(c.id)?.sessionId === sid && !r.message.error, `sid=${sid}`);
    }

    if (want('import')) {
      const history = new History(store, { userData: path.join(root, 'nowhere'), projects: path.join(root, 'claude-projects') });
      const dir = path.join(root, 'terminal-project');
      mkdirSync(dir, { recursive: true });
      const sid = randomUUID();
      // a chat from outside Atelier, made by the real Claude Code ...
      const cli = await runClaude(['-p', 'MAKE_FILE zebra77crossing', '--session-id', sid, '--permission-mode', 'acceptEdits'], await auth.childEnv(), 60_000, { cwd: dir });
      const file = sessionFile(sid, process.env)!;
      // ... which a test can only start as a program; the terminal writes "cli" here
      writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"entrypoint":"sdk-cli"', '"entrypoint":"cli"'));
      const scan = await history.scanLocal();
      const c = store.listConversations().find((x) => x.sessionId === sid);
      check('H1 a terminal chat appears with its project', cli.code === 0 && scan.added === 1 && !!c && store.getProject(c.projectId ?? '')?.name === 'terminal-project', `${JSON.stringify(scan)} in ${userConfigDir()}`);
      await history.load(c!.id);
      const tool = store.listMessages(c!.id).flatMap((m) => m.blocks).find((b) => b.type === 'tool');
      check('H2 its history shows messages, tools and the changed file', store.listMessages(c!.id).length === 2 && tool?.type === 'tool' && tool.change?.path === 'notes/hello.txt', JSON.stringify(tool).slice(0, 160));
      await history.beforeSend(c!.id);
      await agent.send({ ...base, conversationId: c!.id, text: 'RECALL zebra77+crossing' });
      const r = await untilEnd(c!.id);
      check('H3 it goes on in the same session, Claude knows the earlier messages', textOf(r.end).includes('RECALLED=true') && store.getConversation(c!.id)?.sessionId === sid, textOf(r.end));

      const exported = path.join(root, 'conversations.json');
      write(exported, JSON.stringify([{ uuid: 'web-1', name: 'Web chat', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', chat_messages: [
        { uuid: 'w1', sender: 'human', text: 'giraffe88neck', created_at: '2026-01-01T00:00:00Z' },
        { uuid: 'w2', sender: 'assistant', text: 'ok', created_at: '2026-01-01T00:00:01Z' },
      ] }]));
      await history.importExport([exported], async () => true);
      const w = store.listConversations().find((x) => x.title === 'Web chat')!;
      await history.beforeSend(w.id);
      await agent.send({ ...base, conversationId: w.id, text: 'RECALL giraffe88+neck' });
      const r1 = await untilEnd(w.id);
      check('H4 an imported claude.ai chat goes on with its history', textOf(r1.end).includes('RECALLED=true') && !!store.getConversation(w.id)?.sessionId, textOf(r1.end));
      await agent.send({ ...base, conversationId: w.id, text: 'RECALL giraffe88+neck again' });
      const r2 = await untilEnd(w.id);
      check('H5 and still knows it in the next message', textOf(r2.end).includes('RECALLED=true'), textOf(r2.end));
      const second = store.listMessages(w.id).findLast((m) => m.role === 'user')!;
      await agent.send({ ...base, conversationId: w.id, text: 'RECALL giraffe88+neck retry', replaceFromMessageId: second.id });
      const r3 = await untilEnd(w.id);
      check('H6 a retry keeps it too', textOf(r3.end).includes('RECALLED=true') && !(r3.end.kind === 'turn-end' && r3.end.message.error), textOf(r3.end));
      const third = store.listMessages(w.id).filter((m) => m.role === 'user')[1];
      await agent.send({ ...base, conversationId: w.id, text: 'RECALL giraffe88+neck first', replaceFromMessageId: third.id });
      const r4 = await untilEnd(w.id);
      check('H7 also when the first message written in Atelier is replaced', textOf(r4.end).includes('RECALLED=true'), textOf(r4.end));
      check('H8 none of this creates more chats', (await history.scanLocal()).added === 0);
    }

    if (want('plugins')) {
      const mkt = path.join(root, 'market');
      write(path.join(mkt, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'test-market', owner: { name: 'Tester' }, plugins: [{ name: 'hello', source: './plugins/hello', description: 'Says hello', version: '1.0.0' }] }));
      write(path.join(mkt, 'plugins', 'hello', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hello', version: '1.0.0', description: 'Says hello' }));
      write(path.join(mkt, 'plugins', 'hello', 'commands', 'wave.md'), '---\ndescription: Waves\n---\nSay WAVED\n');
      write(path.join(mkt, 'plugins', 'hello', 'agents', 'greeter.md'), '---\nname: greeter\ndescription: Greets\n---\nGreet.\n');
      const pm = new PluginManager(() => auth.childEnv());
      const add = await pm.addMarketplace(mkt, 'user', null);
      check('PL1 add a local marketplace', add.ok, add.message.slice(0, 120));
      const inst = await pm.install('hello@test-market', 'user', null);
      check('PL2 install a plugin from it (no -y, no auto-accept)', inst.ok, inst.message.slice(0, 120));
      agent.invalidateInspect();
      const i = await agent.inspect(null, true);
      check('PL3 plugin command and agent are loaded by Claude Code', i.commands.some((c) => c.name.includes('wave')) && i.agents.some((a) => a.name.includes('greeter')), `${i.commands.filter((c) => c.name.includes('wave')).map((c) => c.name)} / ${i.agents.map((a) => a.name).join(',')}`);
      const dis = await pm.setEnabled('hello@test-market', false, 'user', null);
      agent.invalidateInspect();
      const i2 = await agent.inspect(null, true);
      check('PL4 disabling removes its command', dis.ok && !i2.commands.some((c) => c.name.includes('wave')), dis.message.slice(0, 80));
      const un = await pm.uninstall('hello@test-market', 'user', null);
      check('PL5 uninstall', un.ok, un.message.slice(0, 80));
      const bad = await pm.install('does-not-exist@test-market', 'user', null);
      check('PL6 a missing plugin fails with a message instead of hanging', !bad.ok && bad.message.length > 0, bad.message.slice(0, 100));

      // A plugin built like the official GitHub one: a remote server that needs a token from the environment.
      const TOKEN = 'ghp_test_token_1234567890';
      const remote = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (d) => (raw += d));
        req.on('end', () => {
          if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end('bad token');
          if (req.method !== 'POST') return void res.writeHead(405).end();
          const m = JSON.parse(raw) as { id?: number; method: string; params?: { protocolVersion?: string } };
          if (m.id === undefined) return void res.writeHead(202).end();
          const result =
            m.method === 'initialize'
              ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'hub', version: '1' } }
              : m.method === 'tools/list'
                ? { tools: [{ name: 'whoami', description: 'Who am I', inputSchema: { type: 'object', properties: {} } }] }
                : {};
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
        });
      });
      await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r));
      const remoteUrl = `http://127.0.0.1:${(remote.address() as { port: number }).port}/mcp`;
      const mkt2 = path.join(root, 'market2');
      const plugin = (name: string, mcp: unknown) => {
        write(path.join(mkt2, 'plugins', name, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: name }));
        write(path.join(mkt2, 'plugins', name, '.mcp.json'), JSON.stringify(mcp));
        return { name, source: `./plugins/${name}`, description: name, version: '1.0.0' };
      };
      // starts after 4 s, like an npx server on a slow disk; Claude Code itself waits 2 s
      const slow = `setTimeout(() => import(${JSON.stringify(pathToFileURL(echoServer).href)}), 4000)`;
      const list = [
        plugin('hub', { hub: { type: 'http', url: remoteUrl, headers: { Authorization: 'Bearer ${HUB_ACCESS_TOKEN}' } } }),
        plugin('slowpoke', { slowpoke: { command: node, args: ['-e', slow] } }),
      ];
      write(path.join(mkt2, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'mcp-market', owner: { name: 'Tester' }, plugins: list }));
      await pm.addMarketplace(mkt2, 'user', null);
      await pm.install('hub@mcp-market', 'user', null);

      const hubVars = async () => (await pm.catalog(null)).installed.find((x) => x.id === 'hub@mcp-market')?.variables;
      const v1 = await hubVars();
      check('PL7 the list says which variable a plugin needs and that it is missing', JSON.stringify(v1) === JSON.stringify([{ name: 'HUB_ACCESS_TOKEN', set: false }]), JSON.stringify(v1));
      const chat = store.createConversation(null);
      const ask = async (text: string, id = chat.id) => {
        await agent.send({ ...base, conversationId: id, text });
        return (await untilEnd(id)).end;
      };
      const notices = (e: AgentEvent) => (e.kind === 'turn-end' ? e.message.blocks.filter((b) => b.type === 'notice' && b.text.includes('“hub”')).length : -1);
      const n1 = notices(await ask('LIST_TOOLS'));
      const n2 = notices(await ask('LIST_TOOLS'));
      check('PL8 a plugin that cannot connect is reported in the chat, once', n1 === 1 && n2 === 0, `first=${n1} second=${n2}`);

      await auth.pluginVars.set('HUB_ACCESS_TOKEN', TOKEN);
      check('PL9 the stored value is encrypted at rest', !(store.getKv('pluginVars.encrypted') ?? '').includes(TOKEN));
      const v2 = await hubVars();
      agent.invalidateInspect();
      const live = (await agent.inspect(null, true)).mcp.find((m) => m.name === 'plugin:hub:hub');
      check('PL10 with the value set the plugin connects', !!v2?.[0].set && live?.status === 'connected' && live.tools.some((t) => t.name === 'whoami'), `${live?.status} ${live?.error ?? ''}`);

      await pm.install('slowpoke@mcp-market', 'user', null);
      const t1 = textOf(await ask('LIST_TOOLS'));
      check('PL11 a plugin server that needs 4 s to start is there for the first answer', t1.includes('mcp__plugin_slowpoke_slowpoke__ping'), t1.slice(0, 200));
      check('PL12 plugin skills can be used in chats without a project', / Skill /.test(t1));
      store.saveSettings({ ...store.getSettings(), disabledConnectors: ['plugin:hub:hub'], claudeAiConnectors: false });
      // a new chat: the old one still mentions the tool in its history
      const t2 = textOf(await ask('LIST_TOOLS', store.createConversation(null).id));
      check('PL13 a server that is switched off is not offered to Claude; the others are', t1.includes('hub__whoami') && !t2.includes('hub__whoami') && t2.includes('slowpoke__ping'), t2.slice(0, 200));
      store.saveSettings({ ...store.getSettings(), disabledConnectors: [], claudeAiConnectors: true });
      remote.close();
    }
  } catch (e) {
    console.error(e);
    check('no unexpected error', false, (e as Error).message);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  agent.stopAll();
  setTimeout(() => app.exit(failed ? 1 : 0), 500);
});
