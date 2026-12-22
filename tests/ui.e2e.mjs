// UI end-to-end test: launches the built app under Xvfb, drives it through the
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
// a chat the user had in the terminal before installing Atelier
const cliProj = path.join(root, 'terminal-project');
mkdirSync(cliProj);
const cliSession = randomUUID();
const cliDir = path.join(home, '.claude', 'projects', cliProj.replace(/[^A-Za-z0-9]/g, '-'));
mkdirSync(cliDir, { recursive: true });
const [u1, a1] = [randomUUID(), randomUUID()];
const cliEntry = (o) => JSON.stringify({ isSidechain: false, userType: 'external', entrypoint: 'cli', cwd: cliProj, sessionId: cliSession, version: '2.1.353', timestamp: new Date().toISOString(), ...o });
writeFileSync(
  path.join(cliDir, `${cliSession}.jsonl`),
  [
    cliEntry({ type: 'user', uuid: u1, parentUuid: null, message: { role: 'user', content: 'Question from the terminal' } }),
    cliEntry({ type: 'assistant', uuid: a1, parentUuid: u1, message: { id: 'm1', role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'Answer from the terminal' }] } }),
  ].join('\n') + '\n',
);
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
      if (await evaluate(`(document.body?.innerText ?? "").includes(${JSON.stringify(text)})`)) return true;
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

const mock = spawn(process.execPath, [path.resolve('tests/mock-anthropic.mjs')], { stdio: 'ignore' });
await sleep(800);
let app;
try {
  // ---------- first launch
  app = launch();
  let ui = await run();
  check('app launches and renders', await ui.waitText('Just chat', 30000));
  check('renderer has no Node access', (await ui.evaluate('typeof require === "undefined" && typeof process === "undefined"')) === true);
  check('bridge exposes no credentials API', (await ui.evaluate('JSON.stringify(Object.keys(window.atelier.auth))')) === '["status","login","logout","setApiKey","clearApiKey","openTerminal","probe"]');
  check('a terminal chat is there with its project', (await ui.waitText('Question from the terminal', 15000)) && (await ui.waitText('terminal-project', 5000)));
  await ui.shot('01-empty-not-connected.png');
  await ui.click('Question from the terminal');
  check('and opens with its messages', await ui.waitText('Answer from the terminal', 10000));
  await ui.shot('01b-terminal-chat.png');
  await ui.click('Settings (Ctrl+,)');
  await ui.click('Import chats');
  check('the import page counts it', await ui.waitText('1 chat in Atelier', 5000));
  await ui.shot('01c-import.png');
  await ui.click('Close settings');
  await ui.click('New chat');

  await ui.waitText('Connect a Claude subscription', 30000); // auth status loads asynchronously
  await ui.click('Connect');
  check('settings opens on account', await ui.waitText('Account & Authentication'));
  await ui.shot('02-account-subscription.png');
  await ui.click('Anthropic API key');
  await sleep(1500);
  await ui.typeInto('input[type=password]', 'sk-ant-test-000000000000000000000000');
  await ui.click('Save');
  check('API key accepted', await ui.waitText('API key configured', 40000));
  const leaked = await ui.evaluate('document.body.innerHTML.includes("sk-ant-test-0000")');
  check('key never shown in the DOM after saving', leaked === false);
  await ui.shot('03-account-apikey.png');
  await ui.click('Close settings');

  await ui.typeInto('textarea[aria-label=Message]', 'hello from the UI test');
  await ui.pressEnter('textarea[aria-label=Message]');
  check('chat reply streams into the UI', await ui.waitText('You said: hello from the UI test', 60000));
  check('conversation appears in sidebar', await ui.waitText('hello from the UI test'));
  await ui.shot('04-chat.png');

  // ---------- quit, add a project row, relaunch (restart + persistence)
  await ui.evaluate('setTimeout(() => window.close(), 50), true');
  await new Promise((r) => app.on('exit', r));
  await sleep(800);
  const db = new DatabaseSync(path.join(userData, 'atelier.sqlite'));
  db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run(randomUUID(), 'demo-project', proj, Date.now(), Date.now());
  db.close();

  app = launch();
  ui = await run();
  check('restart: chat history restored', await ui.waitText('hello from the UI test', 30000));
  await ui.click('demo-project');
  check('project selected', await ui.waitText('What should we build in demo-project?'));
  await ui.shot('05-project-empty.png');
  await ui.typeInto('textarea[aria-label=Message]', 'MAKE_FILE in the project');
  await ui.pressEnter('textarea[aria-label=Message]');
  check('permission card shown', await ui.waitText('Create or overwrite this file?', 60000));
  await ui.shot('06-permission.png');
  await ui.click('Allow once');
  check('tool activity shown', await ui.waitText('Created', 60000));
  check('agent wrote the file', existsSync(path.join(proj, 'notes', 'hello.txt')) && readFileSync(path.join(proj, 'notes', 'hello.txt'), 'utf8').includes('hello from the agent'));
  await ui.waitText('Done.', 30000);
  for (let i = 0; i < 40 && !(await ui.evaluate(`!!document.querySelector('[aria-label="Show changed files"]')`)); i++) await sleep(250);
  await ui.click('Show changed files');
  check('changes panel lists the file', await ui.waitText('Changed files'));
  await ui.evaluate(`[...document.querySelectorAll('aside button')].find(b=>b.innerText.includes('notes/hello.txt'))?.click()`);
  await ui.shot('07-changes.png');

  await ui.typeInto('textarea[aria-label=Message]', 'RUN_CMD please');
  await ui.pressEnter('textarea[aria-label=Message]');
  check('command permission shown', await ui.waitText('Run this command?', 60000));
  await ui.shot('08-command-permission.png');

  // while Claude works (here: waits for a permission) a second message is queued and sent afterwards
  await ui.typeInto('textarea[aria-label=Message]', 'QUEUED follow-up');
  await ui.pressEnter('textarea[aria-label=Message]');
  check('a message written while Claude works is queued', (await ui.waitText('Sent when Claude is done', 5000)) && !(await ui.evaluate('document.body.innerText.includes("You said: QUEUED")')));
  await ui.shot('08b-queued.png');

  await ui.typeInto('textarea[aria-label=Message]', 'half a thought');
  await ui.click('Allow once');
  check('the queued message is sent when the turn ends', await ui.waitText('You said: QUEUED follow-up', 60000));
  check('text typed in the meantime stays in the message box', (await ui.evaluate('document.querySelector("textarea[aria-label=Message]").value')) === 'half a thought');

  // drafts belong to their chat
  await ui.click('New chat');
  await sleep(300);
  check('a draft does not follow into another chat', (await ui.evaluate('document.querySelector("textarea[aria-label=Message]").value')) === '');
  await ui.click('MAKE_FILE in the project');
  await sleep(500);
  check('the draft is back in its own chat', (await ui.evaluate('document.querySelector("textarea[aria-label=Message]").value')) === 'half a thought');

  // @ mentions a project file
  const box = 'document.querySelector("textarea[aria-label=Message]")';
  await ui.evaluate(`${box}.focus(), ${box}.select(), true`);
  await ui.cdp.send('Input.insertText', { text: 'look at @hel' });
  check('@ lists project files', await ui.waitText('hello.txt', 5000) && (await ui.evaluate(`!!document.querySelector('[role=listbox][aria-label="Project files"]')`)));
  await ui.shot('08c-mention.png');
  await ui.pressEnter('textarea[aria-label=Message]');
  await sleep(300);
  check('Enter inserts the file', (await ui.evaluate(`${box}.value`)) === 'look at @notes/hello.txt ', await ui.evaluate(`${box}.value`));

  // a screenshot from the clipboard has no path on disk
  await ui.evaluate(`(() => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137,80,78,71])], 'image.png', { type: 'image/png' })); ${box}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  check('a pasted screenshot is attached', await ui.waitText('image.png', 5000));
  await ui.shot('08d-pasted-image.png');

  // sending something that cannot be sent gives it back
  rmSync(path.join(userData, 'attachments', '_pasted'), { recursive: true, force: true });
  await ui.pressEnter('textarea[aria-label=Message]');
  await sleep(1200);
  check('a message that cannot be sent goes back into the box', (await ui.evaluate(`${box}.value`)).startsWith('look at @notes/hello.txt') && (await ui.evaluate('document.body.innerText.includes("image.png")')), await ui.evaluate(`${box}.value`));
  await ui.shot('08e-given-back.png');
  await ui.click('Remove image.png');
  await ui.typeInto('textarea[aria-label=Message]', 'RUN_CMD again');
  await ui.pressEnter('textarea[aria-label=Message]');
  await ui.waitText('Run this command?', 60000);
  await ui.evaluate('location.reload(), true');
  await sleep(1500);
  await ui.waitText('Just chat', 30000);
  await ui.click('MAKE_FILE in the project');
  check('after a window reload the open permission request is still answerable', await ui.waitText('Run this command?', 10000));
  await ui.click('Allow once');
  await ui.waitText('Tool said', 60000);
  for (let i = 0; i < 40 && (await ui.evaluate(`!!document.querySelector('[aria-label="Stop"]')`)); i++) await sleep(250);

  await ui.evaluate(`window.atelier.settings.set({ theme: 'dark' }).then(() => document.documentElement.classList.add('dark'))`);
  await ui.shot('09-dark.png');
  await ui.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('Ran'))?.click()`);
  await ui.shot('10-dark-command-expanded.png');
  await ui.click('Settings (Ctrl+,)');
  await ui.click('Permissions');
  await ui.shot('11-dark-permissions.png');
  // Esc closes only what is on top
  const esc = async () => {
    for (const type of ['keyDown', 'keyUp']) await ui.cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(400);
  };
  await ui.click('Projects');
  await ui.click('Remove from Atelier');
  await ui.waitText('Remove demo-project from Atelier?', 5000);
  await esc();
  check('Esc on a confirmation keeps the settings open', (await ui.evaluate(`[...document.querySelectorAll('[role=dialog]')].map(d => d.getAttribute('aria-label')).join()`)) === 'Settings');
  await ui.click('General');
  await sleep(200);
  await ui.evaluate(`document.querySelector('[role=dialog] [aria-label="Permission mode"]').click(), true`);
  await sleep(400);
  await esc();
  check('Esc on an open dropdown keeps the settings open', (await ui.evaluate(`document.querySelectorAll('[role=dialog]').length + '/' + document.querySelectorAll('[role=dialog] [role=listbox]').length`)) === '1/0');
  await ui.evaluate('setTimeout(() => window.close(), 50), true');
} catch (e) {
  check('unexpected error', false, e.stack);
} finally {
  app?.kill();
  mock.kill();
  rmSync(root, { recursive: true, force: true });
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
