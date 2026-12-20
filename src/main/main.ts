import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { AgentEvent, AppSettings } from '../shared/types.js';
import { AgentManager } from './agent.js';
import { Auth } from './auth.js';
import { sdkVersion } from './claudeBinary.js';
import { Store } from './db.js';
import { listProjectFiles, readClaudeMd, readProjectFile, writeClaudeMd } from './projects.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env.VITE_DEV_SERVER_URL;

app.setName('Atelier');
if (process.platform === 'win32') app.setAppUserModelId('ch.widmer.atelier');

let win: BrowserWindow | null = null;
let store: Store;
let auth: Auth;
let agent: AgentManager;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(init);
}

function init() {
  const userData = app.getPath('userData');
  mkdirSync(userData, { recursive: true });
  store = new Store(path.join(userData, 'atelier.sqlite'));
  auth = new Auth(store, app.getVersion());
  agent = new AgentManager(
    store,
    auth,
    sendEvent,
    {
      scratch: path.join(userData, 'chats'),
      attachments: path.join(userData, 'attachments'),
    },
    confirmProjectTrust,
  );
  applyTheme(store.getSettings().theme);
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  agent?.stopAll();
});

// Block every navigation and window the app did not create; links open in the browser.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-navigate', (ev, url) => {
    if (!isAppUrl(url)) ev.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (ev) => ev.preventDefault());
});

function isAppUrl(url: string) {
  return DEV_URL ? url.startsWith(DEV_URL) : url.startsWith('file://');
}

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return dark ? { color: '#1f1e1d', symbolColor: '#c9c6bf', height: 44 } : { color: '#faf9f5', symbolColor: '#3d3929', height: 44 };
}

function applyTheme(theme: AppSettings['theme']) {
  nativeTheme.themeSource = theme;
}

function createWindow() {
  const saved = (() => {
    try {
      return JSON.parse(store.getKv('windowState') ?? 'null') as { x?: number; y?: number; width: number; height: number; maximized?: boolean } | null;
    } catch {
      return null;
    }
  })();

  win = new BrowserWindow({
    width: saved?.width ?? 1240,
    height: saved?.height ?? 820,
    x: saved?.x,
    y: saved?.y,
    minWidth: 760,
    minHeight: 520,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : overlayColors(),
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  if (saved?.maximized) win.maximize();

  win.once('ready-to-show', () => win?.show());
  const saveState = () => {
    if (!win) return;
    const b = win.getNormalBounds();
    store.setKv('windowState', JSON.stringify({ ...b, maximized: win.isMaximized() }));
  };
  win.on('close', saveState);
  win.on('closed', () => (win = null));

  nativeTheme.on('updated', () => {
    if (win && process.platform !== 'darwin') win.setTitleBarOverlay(overlayColors());
    win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1f1e1d' : '#faf9f5');
  });

  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

/** Native (main-process) dialog, so a compromised renderer cannot answer it. */
async function confirmProjectTrust(projectPath: string, files: string[]): Promise<boolean> {
  const opts = {
    type: 'warning' as const,
    buttons: ['Trust this folder', 'Don\'t trust'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Trust this folder?',
    message: `Do you trust the Claude Code settings in “${path.basename(projectPath) || projectPath}”?`,
    detail:
      `This folder contains Claude Code configuration that can run programs on your computer without asking you first (hooks, MCP servers, plugins):\n\n` +
      files.map((f) => `  • ${f}`).join('\n') +
      `\n\nOnly trust folders whose contents you know. If you don't trust it, Claude still works here but ignores the folder's own settings and CLAUDE.md. Atelier asks again if these files change.`,
  };
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
}

function sendEvent(e: AgentEvent) {
  win?.webContents.send('agent:event', e);
}

// ------------------------------------------------------------------- IPC
type Handler<T extends z.ZodTypeAny> = (args: z.infer<T>, ev: IpcMainInvokeEvent) => unknown;

function handle<T extends z.ZodTypeAny>(channel: string, schema: T, fn: Handler<T>) {
  ipcMain.handle(channel, async (ev, raw) => {
    if (!ev.senderFrame || !isAppUrl(ev.senderFrame.url)) throw new Error('Untrusted sender');
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error(`Invalid arguments for ${channel}`);
    return fn(parsed.data, ev);
  });
}

const none = z.undefined().or(z.null());
const id = z.string().uuid();
const policy = z.enum(['allow', 'ask', 'deny']);
const effort = z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']);
const permMode = z.enum(['default', 'acceptEdits', 'plan']);

function registerIpc() {
  handle('app:info', none, () => ({
    version: app.getVersion(),
    platform: process.platform,
    userData: app.getPath('userData'),
    sdkVersion: sdkVersion(),
  }));

  // settings
  handle('settings:get', none, () => store.getSettings());
  handle(
    'settings:set',
    z
      .object({
        theme: z.enum(['system', 'light', 'dark']),
        sendWithEnter: z.boolean(),
        model: z.string().max(200).nullable(),
        effort,
        permissionMode: permMode,
        policies: z.object({ fileEdits: policy, terminal: policy, network: policy, other: policy }),
        authMode: z.enum(['subscription', 'apiKey']),
        sidebarCollapsed: z.boolean(),
      })
      .partial(),
    (patch) => {
      const prev = store.getSettings();
      const next = { ...prev, ...patch, policies: { ...prev.policies, ...(patch.policies ?? {}) } } as AppSettings;
      store.saveSettings(next);
      if (patch.theme) applyTheme(patch.theme);
      if (patch.authMode && patch.authMode !== prev.authMode) agent.invalidateProbe();
      return next;
    },
  );

  // auth (no credential ever leaves the main process)
  handle('auth:status', none, () => auth.status());
  handle('auth:login', z.enum(['claudeai', 'console']), async (kind) => {
    const r = await auth.login(kind);
    agent.invalidateProbe();
    return r;
  });
  handle('auth:logout', none, async () => {
    await auth.logout();
    agent.invalidateProbe();
  });
  handle('auth:setApiKey', z.string().min(10).max(500), async (key) => {
    await auth.setApiKey(key);
    agent.invalidateProbe();
  });
  handle('auth:clearApiKey', none, () => {
    auth.clearApiKey();
    agent.invalidateProbe();
  });
  handle('auth:openTerminal', none, () => auth.openTerminal());
  handle('auth:probe', z.boolean().optional(), (force) => agent.probe(!!force));

  // projects
  handle('projects:list', none, () => store.listProjects());
  handle('projects:add', none, async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Open a project folder', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    return store.upsertProject(p, path.basename(p) || p);
  });
  handle('projects:rename', z.object({ id, name: z.string().min(1).max(120) }), ({ id, name }) => store.renameProject(id, name));
  handle('projects:remove', id, (pid) => store.removeProject(pid));
  handle('projects:touch', id, (pid) => store.touchProject(pid));
  handle('projects:files', id, (pid) => {
    const p = mustProject(pid);
    return listProjectFiles(p.path);
  });
  handle('projects:readFile', z.object({ id, rel: z.string().min(1).max(1000) }), ({ id, rel }) => readProjectFile(mustProject(id).path, rel));
  handle('projects:getClaudeMd', id, (pid) => readClaudeMd(mustProject(pid).path));
  handle('projects:setClaudeMd', z.object({ id, content: z.string().max(200_000) }), ({ id, content }) =>
    writeClaudeMd(mustProject(id).path, content),
  );
  handle('projects:reveal', id, (pid) => shell.openPath(mustProject(pid).path));

  // conversations
  handle('conv:list', none, () => store.listConversations());
  handle('conv:create', id.nullable(), (projectId) => store.createConversation(projectId));
  handle(
    'conv:update',
    z.object({ id, patch: z.object({ title: z.string().min(1).max(200), starred: z.boolean() }).partial() }),
    ({ id, patch }) => store.updateConversation(id, patch),
  );
  handle('conv:delete', id, (cid) => {
    agent.stop(cid);
    store.deleteConversation(cid);
  });
  handle('conv:messages', id, (cid) => store.listMessages(cid));
  handle('conv:search', z.string().min(1).max(200), (q) => store.searchConversations(q));

  // agent
  handle(
    'agent:send',
    z.object({
      conversationId: id,
      text: z.string().max(500_000),
      attachments: z.array(z.string().max(2000)).max(20),
      model: z.string().max(200).nullable(),
      effort,
      permissionMode: permMode,
      replaceFromMessageId: id.optional(),
    }),
    (payload) => agent.send(payload),
  );
  handle('agent:stop', id, (cid) => agent.stop(cid));
  handle('agent:running', none, () => agent.runningIds());
  handle(
    'agent:permission',
    z.object({ requestId: id, decision: z.enum(['allow', 'allowSession', 'deny']) }),
    ({ requestId, decision }) => agent.answerPermission(requestId, decision),
  );

  // misc
  handle('dialog:pickFiles', none, async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths.filter((p) => existsSync(p) && statSync(p).isFile());
  });
  handle('shell:openExternal', z.string().url().max(2000), (url) => {
    if (!/^https:\/\//i.test(url)) throw new Error('Only https links can be opened');
    return shell.openExternal(url);
  });
}

function mustProject(pid: string) {
  const p = store.getProject(pid);
  if (!p) throw new Error('Project not found');
  return p;
}
