import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, screen, shell, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { AgentEvent, AppSettings, CliResult, HookEntry, Project, TrustReview } from '../shared/types.js';
import { AgentManager } from './agent.js';
import { Auth } from './auth.js';
import { sdkVersion } from './claudeBinary.js';
import { Store } from './db.js';
import { deleteExtension, listExtensions, readHooks, saveAgent, saveCommand, saveSkill, writeHooks } from './extensions.js';
import { History } from './history.js';
import * as S from './ipcSchemas.js';
import { listMcpServers, loginMcpServer, logoutMcpServer, removeMcpServer, saveMcpServer } from './mcp.js';
import { notificationFor } from './notifications.js';
import { PluginManager } from './plugins.js';
import { listProjectFiles, readClaudeMd, readProjectFile, writeClaudeMd } from './projects.js';
import { fingerprintProject, reviewProject } from './trust.js';
import { parseWindowState, placeWindow } from './windowState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env.VITE_DEV_SERVER_URL;

app.setName('Atelier');
if (process.platform === 'win32') app.setAppUserModelId('ch.widmer.atelier');

let win: BrowserWindow | null = null;
let store: Store;
let auth: Auth;
let agent: AgentManager;
let plugins: PluginManager;
let history: History;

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
  try {
    store = new Store(path.join(userData, 'atelier.sqlite'));
  } catch (e) {
    // never start on a database we could not open or update: the user's chats stay untouched on disk
    dialog.showErrorBox('Atelier cannot open its data', `${(e as Error).message}\n\nFile: ${path.join(userData, 'atelier.sqlite')}`);
    app.exit(1);
    return;
  }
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
  history = new History(store, { userData, projects: path.join(app.getPath('documents'), 'Claude Projects') });
  plugins = new PluginManager(() => auth.childEnv());
  try {
    // pasted images that were never sent; sent ones were copied into their chat
    rmSync(pastedDir(), { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  applyTheme(store.getSettings().theme);
  registerIpc();
  nativeTheme.on('updated', () => {
    if (win && process.platform !== 'darwin') win.setTitleBarOverlay(overlayColors());
    win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#1a1c1d' : '#f8f9f8');
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitting = false;
app.on('before-quit', (ev) => {
  if (quitting || !agent || agent.runningIds().length === 0) {
    auth?.close();
    return;
  }
  // let running turns save their partial answers before the process exits
  ev.preventDefault();
  quitting = true;
  void agent.shutdown().finally(() => {
    auth?.close();
    app.quit();
  });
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

// Audit S5: only Atelier's own page counts as the app (not any file:// URL).
const APP_FILE_URL = pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
function isAppUrl(url: string) {
  if (DEV_URL) return url.startsWith(DEV_URL);
  const noHash = url.split('#')[0].split('?')[0];
  return noHash === APP_FILE_URL;
}

function overlayColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  // Matches the main canvas colour (--bg) so the native window controls sit flush in the header.
  return dark ? { color: '#1a1c1d', symbolColor: '#c3cac7', height: 44 } : { color: '#f8f9f8', symbolColor: '#3a4341', height: 44 };
}

function applyTheme(theme: AppSettings['theme']) {
  nativeTheme.themeSource = theme;
}

function createWindow() {
  const saved = placeWindow(
    parseWindowState(store.getKv('windowState')),
    screen.getAllDisplays().map((d) => d.workArea),
  );

  win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 760,
    minHeight: 520,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1c1d' : '#f8f9f8',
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
  if (saved.maximized) win.maximize();

  win.once('ready-to-show', () => win?.show());
  const saveState = () => {
    if (!win) return;
    const b = win.getNormalBounds();
    store.setKv('windowState', JSON.stringify({ ...b, maximized: win.isMaximized() }));
  };
  win.on('close', saveState);
  win.on('closed', () => (win = null));

  win.on('focus', () => win?.flashFrame(false));
  // a crashed renderer leaves an empty window; running turns live in this process and go on
  let reloads = 0;
  win.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || quitting) return;
    agent.diag.add({ level: 'error', source: 'app', text: `The window crashed (${d.reason}) and was reloaded.` });
    if (reloads++ < 3) win?.webContents.reload();
  });

  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

/**
 * Native (main-process) confirmation. Everything that lets new code run on the
 * user's computer (trusting a project, hooks, MCP servers, plugins,
 * marketplaces) is confirmed here, so a compromised renderer cannot approve it.
 * The safe answer is the default button and the Esc answer.
 */
async function confirmNative(o: { title: string; message: string; detail: string; ok: string; cancel?: string; type?: 'warning' | 'question' }): Promise<boolean> {
  const opts = {
    type: o.type ?? ('warning' as const),
    buttons: [o.ok, o.cancel ?? 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: o.title,
    message: o.message,
    detail: o.detail.length > 6000 ? o.detail.slice(0, 6000) + '\n…' : o.detail,
  };
  const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return r.response === 0;
}

function reviewText(r: TrustReview): string {
  const out: string[] = [];
  const sec = (title: string, items: string[]) => {
    if (items.length) out.push(`${title}:\n${items.slice(0, 12).map((x) => `  • ${x}`).join('\n')}${items.length > 12 ? `\n  … and ${items.length - 12} more` : ''}`);
  };
  sec('Hooks (run automatically)', r.hooks.map((h) => `${h.event}${h.matcher ? ` [${h.matcher}]` : ''}: ${h.command.slice(0, 160)}`));
  sec('MCP servers (started automatically)', r.mcpServers.map((m) => `${m.name} (${m.type}): ${m.target.slice(0, 160)}`));
  sec('Helper commands', r.helpers.map((h) => `${h.key}: ${h.command.slice(0, 160)}`));
  sec('Pre-approved permissions', r.permissions.allow);
  sec('Plugins enabled by the project', r.plugins);
  sec('Environment variables set', r.envKeys);
  if (r.skills.length || r.agents.length || r.commands.length) out.push(`Also: ${r.skills.length} skill(s), ${r.agents.length} agent(s), ${r.commands.length} command(s).`);
  sec('Warnings', r.warnings);
  return out.join('\n\n') || `Files: ${r.files.slice(0, 10).join(', ')}`;
}

async function confirmProjectTrust(projectPath: string, review: TrustReview): Promise<boolean> {
  return confirmNative({
    title: 'Trust this folder?',
    message: `Trust the Claude Code configuration in “${path.basename(projectPath) || projectPath}”?`,
    detail:
      `This folder contains Claude Code configuration that can run programs on your computer without asking you first.\n\n${reviewText(review)}\n\n` +
      `Only trust folders whose contents you know. If you don't trust it, Claude still works here but ignores the folder's own settings, hooks, MCP servers, skills, commands and CLAUDE.md. Atelier asks again whenever this configuration changes. You can review or revoke trust in Settings → Projects.`,
    ok: 'Trust this folder',
    cancel: "Don't trust",
  });
}

function sendEvent(e: AgentEvent) {
  win?.webContents.send('agent:event', e);
  notify(e);
}

/** Tells the user that Claude finished or is waiting, but only while they are doing something else. */
function notify(e: AgentEvent) {
  if (!win || win.isFocused() || quitting) return;
  if (e.kind !== 'permission' && e.kind !== 'turn-end') return;
  if (!store.getSettings().notifications) return;
  const n = notificationFor(e, (cid) => store.getConversation(cid)?.title);
  if (!n) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const note = new Notification({ title: n.title, body: n.body });
  shownNotifications.add(note); // a collected Notification object loses its click handler
  const forget = () => shownNotifications.delete(note);
  note.on('click', () => {
    forget();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    sendEvent({ kind: 'open-conversation', conversationId: n.conversationId });
  });
  note.on('close', forget);
  note.on('failed', forget);
  note.show();
}
const shownNotifications = new Set<Notification>();

const pastedDir = () => path.join(app.getPath('userData'), 'attachments', '_pasted');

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

const { none, id } = S;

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
    S.settingsPatch,
    (patch) => {
      const prev = store.getSettings();
      const next = { ...prev, ...patch, policies: { ...prev.policies, ...(patch.policies ?? {}) } } as AppSettings;
      store.saveSettings(next);
      if (patch.theme) applyTheme(patch.theme);
      if (patch.authMode && patch.authMode !== prev.authMode) agent.invalidateProbe();
      if (patch.claudeAiConnectors !== undefined && patch.claudeAiConnectors !== prev.claudeAiConnectors) agent.invalidateInspect();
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
    // the real, long path: Windows 8.3 short names (C:\\PROGRA~1) or a different
    // letter case would make Claude Code treat files in the project as outside it
    let p = r.filePaths[0];
    try {
      p = realpathSync.native(p);
    } catch {
      /* keep what the dialog returned */
    }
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
    z.object({ id, patch: S.conversationPatch }),
    ({ id, patch }) => store.updateConversation(id, patch),
  );
  handle('conv:delete', id, (cid) => {
    agent.stop(cid);
    store.deleteConversation(cid);
    agent.cleanupConversation(cid);
  });
  handle('conv:messages', id, async (cid) => {
    await history.load(cid);
    return store.listMessages(cid);
  });
  handle('conv:search', z.string().min(1).max(200), (q) => store.searchConversations(q));

  // agent
  handle(
    'agent:send',
    S.sendPayload,
    async (payload) => {
      await history.beforeSend(payload.conversationId);
      return agent.send(payload);
    },
  );
  handle('agent:stop', id, (cid) => agent.stop(cid));
  handle('agent:live', none, () => agent.liveStates());
  handle('agent:permission', S.permissionAnswer, ({ requestId, ...answer }) => agent.answerPermission(requestId, answer));
  handle('agent:inspect', S.inspectQuery, ({ projectId, force }) => agent.inspect(projectId, force));
  handle('agent:rewind', S.rewindQuery, ({ conversationId, messageId, dryRun }) => agent.rewindFiles(conversationId, messageId, dryRun));
  handle('agent:chatGrants', id, (cid) => agent.chatGrants(cid));
  handle('agent:clearChatGrants', id, (cid) => agent.clearChatGrants(cid));

  // chats from outside Atelier
  handle('history:scan', none, () => history.scanLocal());
  handle('history:importExport', none, async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose your claude.ai data export',
      defaultPath: app.getPath('downloads'),
      filters: [{ name: 'claude.ai export', extensions: ['zip', 'json'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (r.canceled || !r.filePaths.length) return { cancelled: true, added: 0, updated: [], unchanged: 0, empty: 0, projects: 0 };
    return history.importExport(r.filePaths, (chats, projects, folder) =>
      confirmNative({
        title: 'Import from claude.ai?',
        message: `Import ${chats} ${chats === 1 ? 'chat' : 'chats'} and ${projects.length} ${projects.length === 1 ? 'project' : 'projects'}?`,
        detail: `Each project gets its own folder in ${folder}, with its instructions as CLAUDE.md:\n\n${projects.map((p) => `• ${p}`).join('\n')}`,
        ok: 'Import',
        type: 'question',
      }),
    );
  });

  registerExtensionIpc();

  // misc
  handle('dialog:pickFiles', none, async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths.filter((p) => existsSync(p) && statSync(p).isFile());
  });
  handle('files:savePasted', S.pastedFile, ({ name, data }) => {
    // the name comes from the clipboard: keep only a harmless file name, in a folder of its own
    const safe = path.win32.basename(path.posix.basename(name)).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+|[. ]+$/g, '').slice(-100) || 'pasted-file';
    const dir = path.join(pastedDir(), randomUUID());
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, safe);
    writeFileSync(file, data, { flag: 'wx' });
    return file;
  });
  handle('shell:openExternal', z.string().url().max(2000), (url) => {
    if (!/^https:\/\//i.test(url)) throw new Error('Only https links can be opened');
    return shell.openExternal(url);
  });
}

function projectPathOf(pid: string | null): string | null {
  return pid ? mustProject(pid).path : null;
}

/** Runs a change Atelier makes to a project's Claude Code files; keeps an existing trust grant valid. */
async function ownWrite<T>(pid: string | null, scope: string, fn: () => T | Promise<T>): Promise<T> {
  const p = pid && scope !== 'user' ? mustProject(pid) : null;
  const wasTrusted = p ? agent.trust.state(p.path).status === 'trusted' : false;
  const r = await fn();
  if (p && wasTrusted) {
    const fp = fingerprintProject(p.path);
    if (fp.hash && !fp.incomplete.length) agent.trust.grant(p.path, fp.hash);
  }
  if (p) sendEvent({ kind: 'trust-changed', projectId: p.id });
  agent.invalidateInspect();
  return r;
}

function registerExtensionIpc() {
  // ---------------------------------------------------------------- trust
  handle('trust:state', id, (pid) => agent.trust.state(mustProject(pid).path));
  handle('trust:review', id, (pid) => {
    const p = mustProject(pid);
    const fp = fingerprintProject(p.path);
    return { state: agent.trust.state(p.path, fp), review: reviewProject(p.path, fp) };
  });
  handle('trust:grant', id, async (pid) => {
    const p = mustProject(pid);
    const fp = fingerprintProject(p.path);
    if (!fp.hash) return true;
    if (fp.incomplete.length) throw new Error(`This configuration cannot be trusted because Atelier could not check all of it: ${fp.incomplete.slice(0, 3).join('; ')}`);
    const ok = await confirmProjectTrust(p.path, reviewProject(p.path, fp));
    // trust exactly what was shown: refuse if the files changed while the dialog was open
    const again = fingerprintProject(p.path);
    if (ok && again.hash === fp.hash && !again.incomplete.length) {
      agent.trust.grant(p.path, fp.hash);
      agent.diag.add({ level: 'info', source: 'trust', text: `Trusted ${p.path}` });
    }
    agent.invalidateInspect();
    sendEvent({ kind: 'trust-changed', projectId: p.id });
    return agent.trust.state(p.path).status === 'trusted';
  });
  handle('trust:revoke', id, (pid) => {
    const p = mustProject(pid);
    agent.trust.revoke(p.path);
    agent.diag.add({ level: 'info', source: 'trust', text: `Revoked trust for ${p.path}` });
    agent.invalidateInspect();
    sendEvent({ kind: 'trust-changed', projectId: p.id });
  });

  // --------------------------------------------- skills, agents, commands
  handle('ext:list', id.nullable(), (pid) => listExtensions(projectPathOf(pid)));
  handle('ext:saveSkill', S.skillInput, ({ projectId, ...s }) => ownWrite(projectId, s.scope, () => saveSkill(projectPathOf(projectId), s)));
  handle('ext:saveAgent', S.agentInput, ({ projectId, ...a }) => ownWrite(projectId, a.scope, () => saveAgent(projectPathOf(projectId), a)));
  handle('ext:saveCommand', S.commandInput, ({ projectId, ...c }) => ownWrite(projectId, c.scope, () => saveCommand(projectPathOf(projectId), c)));
  handle('ext:delete', S.extDelete, ({ projectId, kind, scope, name }) => ownWrite(projectId, scope, () => deleteExtension(projectPathOf(projectId), kind, scope, name)));

  // ---------------------------------------------------------------- hooks
  handle('hooks:read', S.hooksQuery, ({ projectId, scope }) => readHooks(scope, projectPathOf(projectId)));
  handle('hooks:write', S.hooksWrite, async ({ projectId, scope, hooks }) => {
    const pp = projectPathOf(projectId);
    const cur = readHooks(scope, pp);
    const key = (h: HookEntry) => `${h.event}\0${h.matcher}\0${h.command}`;
    const known = new Set(cur.hooks.map(key));
    const added = hooks.filter((h) => !known.has(key(h)));
    if (added.length) {
      const ok = await confirmNative({
        title: 'Save hook commands?',
        message: `Claude Code will run ${added.length === 1 ? 'this command' : 'these commands'} automatically, without asking each time:`,
        detail: `${added.map((h) => `• ${h.event}${h.matcher ? ` [${h.matcher}]` : ''}:\n  ${h.command}`).join('\n\n')}\n\nScope: ${scope === 'user' ? 'all projects (your user settings)' : `${scope} settings of this project`}.`,
        ok: 'Save hooks',
      });
      if (!ok) return { ok: false, message: 'Cancelled' } satisfies CliResult;
    }
    await ownWrite(projectId, scope, () => writeHooks(scope, pp, hooks));
    return { ok: true, message: 'Hooks saved' } satisfies CliResult;
  });

  // ------------------------------------------------------------------ MCP
  handle('mcp:list', id.nullable(), (pid) => listMcpServers(projectPathOf(pid)));
  handle('mcp:save', S.mcpInput, async ({ projectId, server }) => {
    const target = server.type === 'stdio' ? [server.command, ...server.args].join(' ') : server.url;
    const ok = await confirmNative({
      title: server.replaces !== undefined ? 'Save MCP server?' : 'Add MCP server?',
      message: `${server.type === 'stdio' ? 'Claude Code will start this program' : 'Claude Code will connect to this server'} in every ${server.scope === 'user' ? 'session' : 'session of this project'}:`,
      detail: `${server.name} (${server.type})\n${target}\n\nOnly add servers you trust: an MCP server can read what Claude sends it and${server.type === 'stdio' ? ' runs with your user rights.' : ' receives the data Claude passes to its tools.'}`,
      ok: 'Save server',
    });
    if (!ok) return { ok: false, message: 'Cancelled' } satisfies CliResult;
    return ownWrite(projectId, server.scope === 'project' ? 'project' : 'user', async () => saveMcpServer(projectPathOf(projectId), server, await auth.childEnv()));
  });
  handle('mcp:remove', S.mcpRef, async ({ projectId, scope, name }) =>
    ownWrite(projectId, scope === 'project' ? 'project' : 'user', async () => removeMcpServer(projectPathOf(projectId), scope, name, await auth.childEnv())),
  );
  handle('mcp:login', S.mcpNameRef, async ({ projectId, name }) => {
    const r = await loginMcpServer(projectPathOf(projectId), name, await auth.childEnv());
    agent.invalidateInspect();
    return r;
  });
  handle('mcp:logout', S.mcpNameRef, async ({ projectId, name }) => {
    const r = await logoutMcpServer(projectPathOf(projectId), name, await auth.childEnv());
    agent.invalidateInspect();
    return r;
  });

  // -------------------------------------------- plugins and marketplaces
  const confirmDeclared = async (res: CliResult, what: string) => {
    if (!res.confirmCommand) return false;
    return confirmNative({
      title: 'Run the marketplace command?',
      message: `${what} needs to run a command that its marketplace declares:`,
      detail: `${res.confirmCommand.command}\n\nsha256 ${res.confirmCommand.sha256}\n\nOnly continue if you trust this marketplace.`,
      ok: 'Run it',
    });
  };
  const scopeLabel = (scope: string, p: Project | null) => (scope === 'user' ? 'for all your projects' : `for ${p?.name ?? 'this project'} (${scope} scope)`);

  handle('plugins:catalog', id.nullable(), (pid) => plugins.catalog(projectPathOf(pid)));
  handle('plugins:details', S.pluginRef, ({ projectId, id: pluginId }) => plugins.details(pluginId, projectPathOf(projectId)));
  handle('plugins:install', S.pluginInstall, async ({ projectId, id: pluginId, scope }) => {
    const p = projectId ? mustProject(projectId) : null;
    if (scope !== 'user' && !p) throw new Error('Choose a project for this scope.');
    const ok = await confirmNative({
      title: 'Install plugin?',
      message: `Install “${pluginId}” ${scopeLabel(scope, p)}?`,
      detail: 'Plugins can add skills, agents, commands, hooks and MCP servers. Hooks and MCP servers run programs on your computer automatically. Only install plugins from marketplaces you trust.',
      ok: 'Install',
    });
    if (!ok) return { ok: false, message: 'Cancelled' } satisfies CliResult;
    return ownWrite(projectId, scope, async () => {
      let res = await plugins.install(pluginId, scope, p?.path ?? null);
      if (!res.ok && (await confirmDeclared(res, `Installing ${pluginId}`))) res = await plugins.install(pluginId, scope, p?.path ?? null, res.confirmCommand!.sha256);
      agent.diag.add({ level: res.ok ? 'info' : 'error', source: 'plugin', text: `Install ${pluginId}: ${res.message}` });
      return res;
    });
  });
  handle('plugins:setVariable', S.pluginVariable, async ({ name, value }) => {
    plugins.assertAsked(name);
    await auth.pluginVars.set(name, value);
    agent.invalidateInspect();
  });
  handle('plugins:uninstall', S.pluginInstall, ({ projectId, id: pluginId, scope }) =>
    ownWrite(projectId, scope, () => plugins.uninstall(pluginId, scope, projectPathOf(projectId))),
  );
  handle('plugins:setEnabled', S.pluginToggle, ({ projectId, id: pluginId, scope, enabled }) =>
    ownWrite(projectId, scope, () => plugins.setEnabled(pluginId, enabled, scope, projectPathOf(projectId))),
  );
  handle('plugins:update', S.pluginRef, async ({ projectId, id: pluginId }) => {
    const pp = projectPathOf(projectId);
    let res = await plugins.update(pluginId, pp);
    if (!res.ok && (await confirmDeclared(res, `Updating ${pluginId}`))) res = await plugins.update(pluginId, pp, res.confirmCommand!.sha256);
    agent.invalidateInspect();
    return res;
  });
  handle('market:add', S.marketAdd, async ({ projectId, source, scope }) => {
    const p = projectId ? mustProject(projectId) : null;
    const ok = await confirmNative({
      title: 'Add marketplace?',
      message: `Add the plugin marketplace “${source}” ${scopeLabel(scope, p)}?`,
      detail: 'A marketplace is a catalog of plugins. Adding it downloads its catalog; nothing is installed until you install a plugin from it.',
      ok: 'Add marketplace',
      type: 'question',
    });
    if (!ok) return { ok: false, message: 'Cancelled' } satisfies CliResult;
    return ownWrite(projectId, scope, () => plugins.addMarketplace(source, scope, p?.path ?? null));
  });
  handle('market:remove', S.marketRef, ({ projectId, name }) => {
    if (!name) throw new Error('Marketplace name required');
    return ownWrite(projectId, 'project', () => plugins.removeMarketplace(name, projectPathOf(projectId)));
  });
  handle('market:update', S.marketRef, ({ projectId, name }) => plugins.updateMarketplace(name, projectPathOf(projectId)));

  // ---------------------------------------------------------- diagnostics
  handle('diag:list', none, () => agent.diag.list());
  handle('diag:clear', none, () => agent.diag.clear());
}

function mustProject(pid: string) {
  const p = store.getProject(pid);
  if (!p) throw new Error('Project not found');
  return p;
}
