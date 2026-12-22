// Values for the environment variables that installed plugins ask for.
//
// A plugin's MCP server can refer to `${NAME}` in its configuration (the
// official GitHub plugin sends `Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}`). In a
// terminal people export the variable in their shell; a desktop app has no
// shell, so Atelier stores the value encrypted with the OS keychain and adds it
// to the environment of the Claude Code processes it starts.
//
// Limit: a process environment is inherited, so shell commands Claude runs can
// read these values, exactly as with an exported variable. The UI says so.
import { safeStorage } from 'electron';

const KV = 'pluginVars.encrypted';
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;

/** Path placeholders Claude Code fills in itself. */
const PROVIDED = new Set(['CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'CLAUDE_PROJECT_DIR']);

/**
 * Variables that change which programs run, which account Claude Code uses or
 * where its data lives. A plugin that asks for one of these gets no input field.
 */
const RESERVED =
  /^(PATH|PATHEXT|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|SYSTEMROOT|WINDIR|COMSPEC|SHELL|TEMP|TMP|TMPDIR|BASH_ENV|ENV|(HTTPS?|ALL|NO)_PROXY|SSL_CERT_.*|(LD|DYLD|NODE|ELECTRON|NPM_CONFIG|PYTHON|GIT|ANTHROPIC|CLAUDE|CLAUDECODE|MCP)(_.*|PATH|HOME|STARTUP)?)$/i;

export function isPluginVariable(name: string): boolean {
  return NAME.test(name) && !RESERVED.test(name);
}

/** The `${NAME}` references without a `:-default` anywhere in a plugin's MCP server configuration. */
export function referencedVariables(mcpServers: unknown): string[] {
  const found = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) if (!PROVIDED.has(m[1]) && isPluginVariable(m[1])) found.add(m[1]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(mcpServers);
  return [...found];
}

interface Kv {
  getKv(key: string): string | null;
  setKv(key: string, value: string): void;
}

export class PluginVars {
  constructor(private store: Kv) {}

  private read(): Record<string, string> {
    try {
      const v = JSON.parse(this.store.getKv(KV) || '{}') as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /** Stores a value; an empty one removes it. */
  async set(name: string, value: string) {
    if (!isPluginVariable(name)) throw new Error(`${name} cannot be set here.`);
    const v = value.trim();
    if (/[\r\n\0]/.test(v)) throw new Error('The value must be a single line.');
    let encrypted = '';
    if (v) {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage is not available on this system, so the value cannot be stored safely.');
      encrypted = (await safeStorage.encryptStringAsync(v)).toString('base64');
    }
    const all = this.read();
    delete all[name];
    if (encrypted) all[name] = encrypted;
    this.store.setKv(KV, JSON.stringify(all));
  }

  /** Decrypted values. One that can no longer be decrypted is left out, so it shows up as missing. */
  async values(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [name, enc] of Object.entries(this.read())) {
      if (!isPluginVariable(name)) continue;
      try {
        out[name] = (await safeStorage.decryptStringAsync(Buffer.from(enc, 'base64'))).result;
      } catch {
        /* missing */
      }
    }
    return out;
  }
}

/** Adds the stored values; on Windows a differently spelled variable of the same name is replaced, not duplicated. */
export function applyVars(env: Record<string, string>, vars: Record<string, string>, platform = process.platform) {
  for (const [name, value] of Object.entries(vars)) {
    if (platform === 'win32') for (const k of Object.keys(env)) if (k.toUpperCase() === name.toUpperCase()) delete env[k];
    env[name] = value;
  }
}

export function hasVar(env: Record<string, unknown>, name: string, platform = process.platform): boolean {
  if (platform !== 'win32') return !!env[name];
  return Object.entries(env).some(([k, v]) => k.toUpperCase() === name.toUpperCase() && !!v);
}
