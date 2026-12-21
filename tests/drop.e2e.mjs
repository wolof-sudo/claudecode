// Audit: drag-and-drop navigation test (based on ui.e2e.mjs): launches the built app under Xvfb, drives it through the
// Chrome DevTools Protocol, and saves screenshots. Needs tests/mock-anthropic.mjs
// (started automatically) and `npm run build` done first. Linux only (used in CI / dev).
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const out = process.env.SHOTS ?? path.resolve('test-screenshots');
const root = path.join(os.tmpdir(), `atelier-ui-${Date.now()}`);
const userData = path.join(root, 'userdata');
const home = path.join(root, 'home');
const proj = path.join(root, 'demo-project');
mkdirSync(out, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(proj, { recursive: true });
writeFileSync(path.join(proj, 'README.md'), '# Demo\n');
const results = [];
const check = (name, ok, info = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${info ? '  — ' + info : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function launch() {
  const electron = path.resolve('node_modules/electron/dist/electron');
  const child = spawn(
    'xvfb-run',
    ['-a', '-s', '-screen 0 1400x900x24', electron, '.', '--no-sandbox', '--password-store=basic', `--user-data-dir=${userData}`, '--remote-debugging-port=9333'],
    { env: { ...process.env, HOME: home, NODE_OPTIONS: '', ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stderr.on('data', (d) => process.env.DEBUG && process.stderr.write(d));
  return child;
}

async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
      const page = list.find((t) => t.type === 'page');
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
        let id = 0;
        const pending = new Map();
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pending.has(d.id)) {
            pending.get(d.id)(d);
            pending.delete(d.id);
          }
        };
        const send = (method, params = {}) =>
          new Promise((r) => {
            const i2 = ++id;
            pending.set(i2, r);
            ws.send(JSON.stringify({ id: i2, method, params }));
          });
        return { send, ws };
      }
    } catch {}
    await sleep(500);
  }
  throw new Error('no devtools target');
}

async function run() {
  const cdp = await connect();
  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  const waitText = async (text, ms = 60000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)) return true;
      await sleep(300);
    }
    return false;
  };
  const click = (text, tag = 'button') =>
    evaluate(`(() => { const els=[...document.querySelectorAll(${JSON.stringify(tag)})].filter(e => e.innerText.trim().startsWith(${JSON.stringify(text)}) || e.getAttribute('aria-label') === ${JSON.stringify(text)}); if(!els.length) return false; els[els.length-1].click(); return true; })()`);
  const typeInto = (selector, value) =>
    evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); const proto = el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto,'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input',{bubbles:true})); return true; })()`);
  const pressEnter = (selector) =>
    evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true; })()`);
  const shot = async (name) => {
    await sleep(400);
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(out, name), Buffer.from(r.result.data, 'base64'));
  };
  await cdp.send('Page.enable');
  return { cdp, evaluate, waitText, click, typeInto, pressEnter, shot };
}


const evil = path.join(root, 'evil.html');
writeFileSync(evil, `<html><body>evil<script>document.title='EVIL api=' + (typeof window.atelier);
if (window.atelier) window.atelier.settings.get().then(s => { document.title = 'EVIL api=object authMode=' + s.authMode; });</script></body></html>`);
const mock = spawn(process.execPath, [path.resolve('tests/mock-anthropic.mjs')], { stdio: 'ignore' });
await sleep(800);
const app = launch();
try {
  const ui = await run();
  await ui.waitText('Just chat', 30000);
  const before = await ui.evaluate('location.href');
  // drop onto the sidebar (left edge), outside the chat drop zone
  const data = { items: [], files: [evil], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await ui.cdp.send('Input.dispatchDragEvent', { type, x: 80, y: 400, data });
  await sleep(2500);
  // positive control: the same simulated drop onto the chat area must attach the file
  for (const type of ['dragEnter', 'dragOver', 'drop']) await ui.cdp.send('Input.dispatchDragEvent', { type, x: 800, y: 450, data });
  await sleep(800);
  check('control: simulated drop onto the chat area attaches the file', await ui.evaluate('document.body.innerText.includes("evil.html")'));
  const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
  const page = list.find((t) => t.type === 'page');
  check('dropping a file on the sidebar does NOT navigate the app window', page.url === before, `url=${page.url}`);
  check('a dropped HTML file does NOT get the atelier API', !/api=object/.test(page.title), `title=${page.title}`);
} catch (e) { check('unexpected', false, e.stack); }
app.kill('SIGTERM');
  spawn('pkill', ['-f', 'remote-debugging-port=9333']);
mock.kill();
setTimeout(() => process.exit(0), 1000);
