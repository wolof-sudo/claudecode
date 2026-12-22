// Authentication.
//
// Subscription mode: the app never sees a password or token. "Connect" opens the
// official, unmodified Claude Code binary's own `claude auth login` in a console
// window; Anthropic's browser flow completes there and Claude Code stores its own
// credentials. The agent later runs that same binary, which reads them itself.
//
// API key mode: the user's own Anthropic Console key, encrypted with the OS
// keychain (Electron safeStorage). It never leaves the main process: Claude Code
// talks to a local relay (apiRelay.ts) with a random token, and the relay adds
// the key. So shell commands Claude runs cannot read it (audit finding C).
import { net, safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import os from 'node:os';
import type { AuthStatus } from '../shared/types.js';
import { claudeExecutablePath, runClaude } from './claudeBinary.js';
import type { Store } from './db.js';
import { ApiRelay } from './apiRelay.js';
import { sanitizeChildEnv } from './env.js';
import { PluginVars, applyVars } from './pluginVars.js';

const KEY_KV = 'apiKey.encrypted';

export class Auth {
  private loginRunning = false;
  private relay: ApiRelay | null = null;
  readonly pluginVars: PluginVars;

  constructor(private store: Store, private appVersion: string) {
    this.pluginVars = new PluginVars(store);
  }

  hasStoredApiKey(): boolean {
    return !!this.store.getKv(KEY_KV);
  }

  async setApiKey(key: string) {
    const trimmed = key.trim();
    if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(trimmed)) {
      throw new Error('That does not look like an Anthropic API key (it should start with "sk-ant-").');
    }
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Secure storage is not available on this system, so the key cannot be stored safely.');
    }
    this.store.setKv(KEY_KV, (await safeStorage.encryptStringAsync(trimmed)).toString('base64'));
  }

  clearApiKey() {
    this.store.setKv(KEY_KV, ''); // empty string = removed
  }

  private async readApiKey(): Promise<string | null> {
    const v = this.store.getKv(KEY_KV);
    if (!v) return null;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(v, 'base64'));
      if (shouldReEncrypt) this.store.setKv(KEY_KV, (await safeStorage.encryptStringAsync(result)).toString('base64'));
      return result;
    } catch {
      return null;
    }
  }

  /** Stops the local API relay (app quit). */
  close() {
    this.relay?.close();
    this.relay = null;
  }

  /** Environment for every Claude Code child process. Main process only. */
  async childEnv(): Promise<Record<string, string>> {
    const env = sanitizeChildEnv(process.env);
    applyVars(env, await this.pluginVars.values());
    env.CLAUDE_AGENT_SDK_CLIENT_APP = `atelier/${this.appVersion}`;
    if (this.store.getSettings().authMode === 'apiKey' && this.hasStoredApiKey()) {
      this.relay ??= new ApiRelay(
        () => this.readApiKey(),
        // where the real requests go: the API, or a gateway the user configured for Atelier itself
        process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
        (url, init) => net.fetch(url, { ...init, body: init.body as unknown as BodyInit | undefined }),
      );
      // fails closed: without the relay Claude Code gets no credentials at all
      env.ANTHROPIC_BASE_URL = await this.relay.start();
      env.ANTHROPIC_API_KEY = this.relay.token;
    }
    return env;
  }

  async status(): Promise<AuthStatus> {
    const settings = this.store.getSettings();
    const base: AuthStatus = {
      loggedIn: false,
      method: 'none',
      mode: settings.authMode,
      hasStoredApiKey: !!(await this.readApiKey()),
    };
    const env = await this.childEnv();
    try {
      const [ver, st] = await Promise.all([
        runClaude(['--version'], env, 20_000),
        runClaude(['auth', 'status', '--json'], env, 20_000),
      ]);
      base.cliVersion = ver.stdout.trim().split(' ')[0] || undefined;
      const json = JSON.parse(st.stdout || '{}') as {
        loggedIn?: boolean;
        authMethod?: string;
        loginExpiresAt?: string | null;
        email?: string;
        orgName?: string;
        subscriptionType?: string;
      };
      base.method = json.authMethod ?? 'none';
      base.loginExpiresAt = json.loginExpiresAt ?? null;
      if (json.email) base.email = json.email;
      if (json.orgName) base.organization = json.orgName;
      if (json.subscriptionType) base.subscriptionType = json.subscriptionType;
      if (settings.authMode === 'apiKey') {
        base.loggedIn = base.hasStoredApiKey;
        base.method = base.hasStoredApiKey ? 'api_key' : 'none';
      } else {
        // Only a claude.ai login counts as "subscription connected".
        base.loggedIn = !!json.loggedIn && !/api.?key/i.test(base.method);
      }
    } catch (e) {
      base.error = `Could not run the bundled Claude Code: ${(e as Error).message}`;
    }
    return base;
  }

  /**
   * Opens Claude Code's own login in a visible console window and resolves when
   * that window is closed. The browser sign-in happens on Anthropic's site.
   */
  async login(kind: 'claudeai' | 'console' = 'claudeai'): Promise<{ started: boolean; message?: string }> {
    if (this.loginRunning) return { started: false, message: 'A sign-in window is already open.' };
    const env = await this.childEnv();
    const exe = claudeExecutablePath();
    const args = ['auth', 'login', kind === 'console' ? '--console' : '--claudeai'];
    return new Promise((resolve) => {
      let child;
      try {
        if (process.platform === 'win32') {
          // `start /wait` opens a real console window (with working stdin for pasting
          // a login code) and cmd.exe exits when that window's program exits.
          child = spawn('cmd.exe', ['/d', '/s', '/c', winStart('Claude sign-in', exe, args, true)], {
            env,
            windowsHide: true,
            windowsVerbatimArguments: true,
            cwd: os.homedir(),
          });
        } else if (process.platform === 'darwin') {
          const cmd = [exe, ...args].map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
          child = spawn('osascript', ['-e', `tell application "Terminal" to do script "${cmd.replace(/"/g, '\\"')}"`, '-e', 'tell application "Terminal" to activate']);
        } else {
          child = spawn('x-terminal-emulator', ['-e', exe, ...args], { env, detached: true, stdio: 'ignore' });
        }
      } catch (e) {
        resolve({ started: false, message: (e as Error).message });
        return;
      }
      this.loginRunning = true;
      child.on('error', (e) => {
        this.loginRunning = false;
        resolve({ started: false, message: `Could not open a terminal: ${e.message}. Run "${exe}" auth login yourself.` });
      });
      child.on('exit', () => {
        this.loginRunning = false;
        resolve({ started: true });
      });
    });
  }

  async logout(): Promise<void> {
    await runClaude(['auth', 'logout'], await this.childEnv(), 30_000);
  }

  /** Opens an interactive Claude Code session in a console (e.g. to accept updated terms). */
  async openTerminal(cwd?: string) {
    const env = await this.childEnv();
    const exe = claudeExecutablePath();
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/d', '/s', '/c', winStart('Claude Code', exe, [], false)], {
        env,
        windowsHide: true,
        windowsVerbatimArguments: true,
        cwd: cwd ?? os.homedir(),
        detached: true,
        stdio: 'ignore',
      }).unref();
    } else {
      spawn('x-terminal-emulator', ['-e', exe], { env, detached: true, stdio: 'ignore', cwd: cwd ?? os.homedir() }).unref();
    }
  }
}

/** Builds `"start "title" [/wait] "exe" args…"` for cmd.exe /s /c. Args are fixed literals. */
function winStart(title: string, exe: string, args: string[], wait: boolean) {
  if (/["%^&|<>]/.test(exe)) throw new Error('Unsupported characters in the Claude Code path');
  return `"start "${title}" ${wait ? '/wait ' : ''}"${exe}" ${args.join(' ')}"`;
}
