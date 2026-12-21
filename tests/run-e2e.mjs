// Builds tests/<name>.e2e.ts and runs it inside Electron against the mock model
// server. Usage: node tests/run-e2e.mjs agent|audit|features
//
// The child gets a CLEAN environment (audit finding S3): inherited CLAUDE_* /
// ANTHROPIC_* variables from the developer's shell change Claude Code's
// behaviour and once made a security test pass falsely.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const name = process.argv[2];
if (!/^[a-z-]+$/.test(name ?? '')) throw new Error('usage: node tests/run-e2e.mjs <name>');
await build({
  entryPoints: [`tests/${name}.e2e.ts`],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron', '@anthropic-ai/claude-agent-sdk'],
  outfile: `dist-test/${name}.e2e.mjs`,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
mkdirSync('dist-test', { recursive: true });
if (!existsSync('dist-test/node_modules')) symlinkSync(path.resolve('node_modules'), 'dist-test/node_modules', 'junction');

const port = String(8787 + Math.floor(Math.random() * 500));
const home = path.join(os.tmpdir(), `atelier-e2e-home-${name}-${process.pid}`);
rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true });

const KEEP = ['PATH', 'Path', 'TMPDIR', 'TEMP', 'TMP', 'DISPLAY', 'XAUTHORITY', 'LANG', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'COMSPEC', 'PATHEXT',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'CI', 'GITHUB_ACTIONS',
  // Claude Code on Windows needs Git Bash; keep an explicit location if the machine sets one
  'CLAUDE_CODE_GIT_BASH_PATH',
  // Windows: Chromium and child processes expect these to exist
  'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'PROGRAMDATA', 'ProgramData', 'ALLUSERSPROFILE', 'PUBLIC', 'ELECTRON_ENABLE_LOGGING'];
const env = {};
for (const k of KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  MOCK_PORT: port,
  ATELIER_TEST_HOME: home,
  NODE_OPTIONS: '',
});

for (const d of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(d, { recursive: true });

const mock = spawn(process.execPath, ['tests/mock-anthropic.mjs'], { stdio: 'ignore', env: { ...env } });
await new Promise((r) => setTimeout(r, 800));
const electron = (await import('electron')).default;
const args = ['--no-sandbox', '--password-store=basic', `dist-test/${name}.e2e.mjs`];
const cmd = process.platform === 'linux' && !process.env.DISPLAY ? 'xvfb-run' : electron;
const child = spawn(cmd, cmd === 'xvfb-run' ? ['-a', electron, ...args] : args, { stdio: 'inherit', env });
child.on('error', (e) => console.error(`could not start Electron: ${e.message}`));
child.on('exit', (code, signal) => {
  if (code !== 0) console.error(`Electron exited with code ${code}${signal ? ` (${signal})` : ''}`);
  mock.kill();
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    /* Windows may still hold a file open for a moment */
  }
  process.exit(code ?? 1);
});
