// Builds and runs tests/audit.e2e.ts inside Electron against the mock model server.
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['tests/audit.e2e.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron', '@anthropic-ai/claude-agent-sdk'],
  outfile: 'dist-test/audit.e2e.mjs',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
mkdirSync('dist-test', { recursive: true });
if (!existsSync('dist-test/node_modules')) symlinkSync('../node_modules', 'dist-test/node_modules', 'dir');
const mock = spawn(process.execPath, ['tests/mock-anthropic.mjs'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));
const electron = (await import('electron')).default;
const args = ['--no-sandbox', '--password-store=basic', 'dist-test/audit.e2e.mjs'];
const cmd = process.platform === 'linux' && !process.env.DISPLAY ? 'xvfb-run' : electron;
const child = spawn(cmd, cmd === 'xvfb-run' ? ['-a', electron, ...args] : args, {
  stdio: 'inherit',
  env: { ...process.env, HOME: `${process.env.TMPDIR ?? '/tmp'}/atelier-e2e-home`, ANTHROPIC_BASE_URL: 'http://127.0.0.1:8787', NODE_OPTIONS: '' },
});
child.on('exit', (code) => {
  mock.kill();
  process.exit(code ?? 1);
});
