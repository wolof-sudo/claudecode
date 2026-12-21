// Smoke test for the PACKAGED app (release/win-unpacked/Atelier.exe on Windows,
// release/linux-unpacked/atelier on Linux). It launches the production build,
// connects over the DevTools protocol and, against the mock model server,
// runs one real agent turn through the bundled Claude Code binary.
//
// usage: node tests/smoke-packaged.mjs <path-to-executable>
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = path.resolve(process.argv[2] ?? '');
const port = 9444;
const tmp = path.join(os.tmpdir(), `atelier-smoke-${Date.now()}`);
mkdirSync(tmp, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
};

const mock = spawn(process.execPath, [path.resolve('tests/mock-anthropic.mjs')], { stdio: 'ignore' });
const args = [`--user-data-dir=${path.join(tmp, 'ud')}`, `--remote-debugging-port=${port}`, '--password-store=basic'];
if (process.platform === 'linux') args.push('--no-sandbox');
const env = { ...process.env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787', NODE_OPTIONS: '' };
const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
const app = spawn(useXvfb ? 'xvfb-run' : exe, useXvfb ? ['-a', exe, ...args] : args, { env, stdio: 'ignore' });

async function connect() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
        let id = 0;
        const pending = new Map();
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          pending.get(d.id)?.(d);
          pending.delete(d.id);
        };
        return async (expr) => {
          const i2 = ++id;
          const r = await new Promise((res) => {
            pending.set(i2, res);
            ws.send(JSON.stringify({ id: i2, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
          });
          if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'eval failed');
          return r.result?.result?.value;
        };
      }
    } catch {}
    await sleep(500);
  }
  throw new Error('packaged app did not expose a page');
}

try {
  const evaluate = await connect();
  for (let i = 0; i < 60 && !(await evaluate('document.body?.innerText.includes("Just chat") === true')); i++) await sleep(500);
  check('packaged app renders', await evaluate('document.body?.innerText.includes("Just chat") === true'));
  const st = await evaluate('window.atelier.auth.status()');
  check('bundled Claude Code runs from app.asar.unpacked', !!st.cliVersion, `version ${st.cliVersion} ${st.error ?? ''}`);
  await evaluate(`window.atelier.settings.set({ authMode: 'apiKey' })`);
  await evaluate(`window.atelier.auth.setApiKey('sk-ant-test-000000000000000000000000')`);
  const reply = await evaluate(`new Promise(async (resolve) => {
    const c = await window.atelier.conversations.create(null);
    const off = window.atelier.agent.onEvent((e) => {
      if (e.kind === 'turn-end' && e.conversationId === c.id) { off(); resolve({ text: e.message.blocks.map(b => b.text || '').join(''), error: e.message.error }); }
    });
    await window.atelier.agent.send({ conversationId: c.id, text: 'smoke test ping', attachments: [], model: null, effort: 'default', permissionMode: 'default' });
    setTimeout(() => resolve({ text: '', error: 'timeout' }), 120000);
  })`);
  check('packaged app completes an agent turn', reply.text.includes('smoke test ping') && !reply.error, reply.error ?? reply.text.slice(0, 80));
  await evaluate('setTimeout(() => window.close(), 50), true').catch(() => {});
} catch (e) {
  check('unexpected error', false, e.message);
} finally {
  await sleep(1500);
  app.kill();
  mock.kill();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
