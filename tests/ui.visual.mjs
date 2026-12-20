// Visual review harness: seeds a realistic workspace (projects, chats across several days,
// a long answer with Markdown, code, tables and tool activity), then screenshots the main
// screens and overlays in light and dark at several window sizes.
// Needs `npm run build` first. Linux + Xvfb (like tests/ui.e2e.mjs). Output: SHOTS or ./visual-screenshots
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const out = process.env.SHOTS ?? path.resolve('visual-screenshots');
const root = path.join(os.tmpdir(), `atelier-visual-${Date.now()}`);
const userData = path.join(root, 'userdata');
const home = path.join(root, 'home');
const proj = path.join(root, 'atelier-web');
for (const d of [out, home, proj]) mkdirSync(d, { recursive: true });
mkdirSync(path.join(proj, '.claude', 'skills', 'release-notes'), { recursive: true });
writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write .' }] }] } }));
writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { postgres: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-postgres'], env: { DATABASE_URL: 'x' } } } }));
writeFileSync(path.join(proj, '.claude', 'skills', 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Drafts release notes from merged pull requests\n---\nCollect merged PRs and group them.\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function launch() {
  const electron = path.resolve('node_modules/electron/dist/electron');
  return spawn(
    'xvfb-run',
    ['-a', '-s', '-screen 0 2600x1500x24', electron, '.', '--no-sandbox', '--password-store=basic', `--user-data-dir=${userData}`, '--remote-debugging-port=9334'],
    { env: { ...process.env, HOME: home, NODE_OPTIONS: '', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787' }, stdio: 'ignore' },
  );
}

async function connect() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9334/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
        let id = 0;
        const pending = new Map();
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pending.has(d.id)) (pending.get(d.id)(d), pending.delete(d.id));
        };
        const send = (method, params = {}) =>
          new Promise((r) => {
            const i2 = ++id;
            pending.set(i2, r);
            ws.send(JSON.stringify({ id: i2, method, params }));
          });
        const evaluate = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
          if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
          return r.result?.result?.value;
        };
        for (let k = 0; k < 60 && !(await evaluate('!!document.querySelector("aside")').catch(() => false)); k++) await sleep(250);
        return { send, evaluate };
      }
    } catch {}
    await sleep(400);
  }
  throw new Error('no devtools target');
}

const mock = spawn(process.execPath, [path.resolve('tests/mock-anthropic.mjs')], { stdio: 'ignore' });
await sleep(800);

// ---------- first launch: create the database and store an API key
let app = launch();
let ui = await connect();
await ui.evaluate(`window.atelier.settings.set({ authMode: 'apiKey' }).then(() => window.atelier.auth.setApiKey('sk-ant-test-000000000000000000000000')).then(() => true)`);
await ui.evaluate('setTimeout(() => window.close(), 50), true');
await new Promise((r) => app.on('exit', r));
await sleep(600);

// ---------- seed realistic content
const db = new DatabaseSync(path.join(userData, 'atelier.sqlite'));
const now = Date.now();
const day = 86400000;
const pid = randomUUID();
db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run(pid, 'atelier-web', proj, now, now);
db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run(randomUUID(), 'invoice-parser', path.join(root, 'invoice-parser'), now, now - day);
const conv = (title, projectId, updatedAt, starred = 0) => {
  const id = randomUUID();
  db.prepare('INSERT INTO conversations(id,title,project_id,session_id,starred,model,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id, title, projectId, null, starred, null, updatedAt, updatedAt);
  return id;
};
let seq = 0;
const msg = (cid, role, blocks, t, extra = {}) =>
  db
    .prepare('INSERT INTO messages(id,conversation_id,role,blocks,attachments,sdk_uuid,error,meta,created_at,seq) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(), cid, role, JSON.stringify(blocks), extra.attachments ? JSON.stringify(extra.attachments) : null, null, extra.error ?? null, null, t, ++seq);

conv('Weekly planning notes', null, now - 40 * day);
conv('Compare Postgres hosting options', null, now - 9 * day);
conv('Draft release notes for 0.2', null, now - 3 * day, 1);
conv('Why does the build fail on CI?', pid, now - day - 3600000);
conv('Explain React Server Components', null, now - 7200000);
const main = conv('Add rate limiting to the API', pid, now - 60000);

const diff = `===================================================================
--- src/server/limit.ts
+++ src/server/limit.ts
@@ -1,6 +1,14 @@
 import type { Request, Response, NextFunction } from 'express';
+import { TokenBucket } from './bucket';

-export function limit(_req: Request, _res: Response, next: NextFunction) {
-  next();
+const buckets = new Map<string, TokenBucket>();
+
+export function limit(req: Request, res: Response, next: NextFunction) {
+  const key = req.ip ?? 'anon';
+  const bucket = buckets.get(key) ?? buckets.set(key, new TokenBucket(60, 1)).get(key)!;
+  if (!bucket.take()) return res.status(429).json({ error: 'Too many requests' });
+  next();
 }
`;
msg(main, 'user', [{ type: 'text', text: 'Add rate limiting to the public API. 60 requests per minute per IP is fine. Keep it dependency-free.' }], now - 300000, {
  attachments: [{ name: 'api-spec.pdf', path: '/tmp/api-spec.pdf', size: 1200 }],
});
msg(
  main,
  'assistant',
  [
    { type: 'thinking', text: 'The user wants a per-IP limit without new dependencies. A token bucket in memory is the simplest option for a single instance.' },
    { type: 'tool', id: 't1', name: 'Grep', input: { pattern: 'app.use\\(' }, status: 'done', result: 'src/server/index.ts:14' },
    { type: 'tool', id: 't2', name: 'Read', input: { file_path: `${proj}/src/server/index.ts` }, status: 'done', result: '...' },
    { type: 'tool', id: 't3', name: 'Read', input: { file_path: `${proj}/src/server/limit.ts` }, status: 'done', result: '...' },
    { type: 'tool', id: 't4', name: 'Glob', input: { pattern: 'src/**/*.test.ts' }, status: 'done', result: 'src/server/index.test.ts' },
    {
      type: 'text',
      text:
        "I'll add a small **token bucket** per client IP. It refills one token per second up to 60, so short bursts work but sustained traffic is capped at about 60 requests a minute.\n\n" +
        '| Option | New dependency | Works across instances |\n|---|---|---|\n| In-memory token bucket | No | No |\n| Redis counter | Yes | Yes |\n| Reverse proxy limit | No | Yes |\n\n' +
        'The in-memory version fits your constraint. If you later run more than one instance, move the counter to Redis.',
    },
    {
      type: 'tool',
      id: 't5',
      name: 'Write',
      input: { file_path: `${proj}/src/server/bucket.ts` },
      status: 'done',
      change: { path: 'src/server/bucket.ts', kind: 'added', additions: 18, deletions: 0, diff: '@@ -0,0 +1,3 @@\n+export class TokenBucket {\n+  constructor(private size: number, private perSecond: number) {}\n+}\n' },
    },
    { type: 'tool', id: 't6', name: 'Edit', input: { file_path: `${proj}/src/server/limit.ts` }, status: 'done', change: { path: 'src/server/limit.ts', kind: 'modified', additions: 8, deletions: 2, diff } },
    {
      type: 'tool',
      id: 't7',
      name: 'Bash',
      input: { command: 'npm test -- --run src/server', description: 'Run the server tests' },
      status: 'done',
      result: Array.from({ length: 26 }, (_, i) => (i === 25 ? ' Test Files  4 passed (4)\n      Tests  31 passed (31)' : ` ✓ src/server/case-${i + 1}.test.ts (${(i % 5) + 2} tests) ${12 + i}ms`)).join('\n'),
    },
    {
      type: 'text',
      text:
        'Done. The limiter is wired in before the routes:\n\n```ts\nimport { limit } from "./limit";\n\napp.use(limit); // 60 requests per minute per IP\napp.use("/api", routes);\n```\n\n' +
        'All 31 server tests pass. Two things to know:\n\n1. Behind a proxy, set `app.set("trust proxy", 1)` so `req.ip` is the client, not the proxy.\n2. Buckets live in memory and reset when the server restarts.',
    },
  ],
  now - 240000,
);
msg(main, 'user', [{ type: 'text', text: 'Can you also return a Retry-After header?' }], now - 120000);
msg(
  main,
  'assistant',
  [
    { type: 'tool', id: 'e1', name: 'Bash', input: { command: 'npm run typecheck' }, status: 'error', result: "src/server/limit.ts(11,41): error TS2339: Property 'retryAfter' does not exist on type 'TokenBucket'." },
  ],
  now - 60000,
  { error: 'Claude Code exited before finishing the turn (exit code 1). Check your connection and try again.' },
);
db.close();

// ---------- second launch: screenshots
app = launch();
ui = await connect();
const { send, evaluate } = ui;
await send('Page.enable');
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const shot = async (name, wait = 450) => {
  await sleep(wait);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(out, name), Buffer.from(r.result.data, 'base64'));
  console.log('shot', name);
};
const theme = (t) => evaluate(`window.atelier.settings.set({ theme: '${t}' }).then(() => { document.documentElement.classList.toggle('dark', ${t === 'dark'}); return true; })`);
const clickText = (text, sel = 'button') =>
  evaluate(`(() => { const el=[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.innerText.trim().startsWith(${JSON.stringify(text)}) || e.getAttribute('aria-label') === ${JSON.stringify(text)}); el?.click(); return !!el; })()`);
const key = (k, mods = {}) => evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, ctrlKey: ${!!mods.ctrl}, shiftKey: ${!!mods.shift}, bubbles: true })), true`);
const scrollChat = (to) => evaluate(`(() => { const s=[...document.querySelectorAll('main .scroll-thin')].find(e => e.scrollHeight > e.clientHeight); if (s) s.scrollTop = ${to === 'bottom' ? 's.scrollHeight' : to}; return true; })()`);

try {
  await sleep(2500);
  await theme('light');
  await size(1366, 768);
  await shot('01-light-empty-1366.png');
  await clickText('Add rate limiting to the API');
  await sleep(600);
  await scrollChat(0);
  await shot('02-light-chat-top-1366.png');
  await scrollChat('bottom');
  await shot('03-light-chat-bottom-1366.png');
  await clickText('4 steps');
  await scrollChat(0);
  await shot('04-light-steps-expanded-1366.png');
  await clickText('3 steps');
  await sleep(300);
  await clickText('Ran');
  await sleep(300);
  await evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('Ran'))?.scrollIntoView({block:'start'}), true`);
  await shot('05-light-command-output-1366.png');

  await theme('dark');
  await size(1920, 1080);
  await scrollChat(0);
  await shot('06-dark-chat-1920.png');
  await clickText('Show changed files');
  await clickText('src/server/limit.ts', 'aside button');
  await shot('07-dark-changes-1920.png');

  await size(2560, 1440);
  await shot('08-dark-chat-2560.png');

  await size(900, 620);
  await shot('09-dark-narrow-changes-900.png');
  await clickText('Close');
  await scrollChat('bottom');
  await shot('10-dark-narrow-900.png');

  await size(1366, 768);
  await key('k', { ctrl: true });
  await shot('11-dark-palette.png');
  await evaluate(`(() => { const i=document.querySelector('[role=dialog] input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'rate'); i.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  await shot('12-dark-palette-query.png', 700);
  await key('Escape');
  await sleep(300);

  await evaluate(`(() => { const b=[...document.querySelectorAll('aside button')].find(e => e.innerText.startsWith('Compare Postgres')); const r=b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+60,clientY:r.top+16})); return true; })()`);
  await shot('13-dark-context-menu.png');
  await key('Escape');
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})), true`);
  await sleep(200);

  await clickText('Model');
  await shot('14-dark-model-dropdown.png');
  await evaluate(`document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})), true`);
  await sleep(200);

  await theme('light');
  await evaluate(`(() => { const b=[...document.querySelectorAll('aside button')].find(e => e.innerText.startsWith('Weekly planning')); const r=b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+60,clientY:r.top+16})); return true; })()`);
  await sleep(250);
  await clickText('Delete', '[role=menu] button');
  await shot('15-light-confirm-delete.png');
  await clickText('Cancel');
  await sleep(300);

  await key(',', { ctrl: true });
  await clickText('Appearance', '[role=dialog] button');
  await shot('16-light-settings-appearance.png');
  await clickText('Keyboard shortcuts', '[role=dialog] button');
  await shot('17-light-settings-shortcuts.png');
  await clickText('Models', '[role=dialog] button');
  await shot('18-light-settings-models.png');
  await clickText('Projects', '[role=dialog] button');
  await clickText('atelier-web', '[role=dialog] button');
  await shot('19-light-settings-projects.png');
  // Claude Code sections (project has its own hooks + MCP server, so it is restricted)
  await clickText('Skills', '[role=dialog] button');
  await shot('19b-light-settings-skills.png', 1500);
  await clickText('New skill', '[role=dialog] button');
  await shot('19c-light-settings-skill-editor.png');
  await clickText('Hooks', '[role=dialog] button');
  await shot('19d-light-settings-hooks.png', 1500);
  await clickText('MCP servers', '[role=dialog] button');
  await shot('19e-light-settings-mcp.png', 6000);
  await clickText('Diagnostics', '[role=dialog] button');
  await shot('19f-light-settings-diagnostics.png');
  await theme('dark');
  await clickText('General', '[role=dialog] button');
  await shot('20-dark-settings-general.png');
  await clickText('Close settings');
  await sleep(300);

  await evaluate(`window.atelier.settings.set({ sidebarCollapsed: true }).then(() => true)`);
  await clickText('New chat');
  await clickText('atelier-web');
  await evaluate(`location.reload(), true`);
  await sleep(2500);
  await size(1366, 768);
  await clickText('atelier-web');
  await shot('21-dark-collapsed-project-empty.png');
  await evaluate(`window.atelier.settings.set({ sidebarCollapsed: false, theme: 'light' }).then(() => true)`);
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await evaluate('setTimeout(() => window.close(), 50), true').catch(() => {});
  await sleep(800);
  app.kill();
  mock.kill();
  rmSync(root, { recursive: true, force: true });
}
