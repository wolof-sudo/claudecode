// Bundles the Electron main process (ESM) and the preload script (CJS, sandboxed).
import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');
const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  external: ['electron', '@anthropic-ai/claude-agent-sdk'],
};
const configs = [
  {
    ...common,
    entryPoints: ['src/main/main.ts'],
    outfile: 'dist-electron/main.mjs',
    format: 'esm',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  },
  { ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist-electron/preload.cjs', format: 'cjs' },
];

if (watch) {
  for (const c of configs) await (await context(c)).watch();
} else {
  await Promise.all(configs.map((c) => build(c)));
}
