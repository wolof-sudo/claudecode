// Dev: Vite dev server for the renderer + esbuild watch for main/preload + Electron.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen();
const url = server.resolvedUrls.local[0];
spawn(process.execPath, ['scripts/build-main.mjs', '--watch'], { stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 1500));
const electronPath = (await import('electron')).default;
const child = spawn(electronPath, ['.'], { stdio: 'inherit', env: { ...process.env, VITE_DEV_SERVER_URL: url } });
child.on('exit', (code) => {
  server.close();
  process.exit(code ?? 0);
});
