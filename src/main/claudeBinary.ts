// Locates the unmodified Claude Code binary that ships with the Agent SDK
// (@anthropic-ai/claude-agent-sdk-<platform>-<arch>) and runs CLI commands with it.
import { app } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

export function platformPackage(): string {
  return `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
}

export function claudeExecutablePath(): string {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  if (app.isPackaged) {
    // electron-builder unpacks the binary out of app.asar (see asarUnpack).
    const p = path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', ...platformPackage().split('/'), exe);
    if (existsSync(p)) return p;
  }
  const pkgJson = require.resolve(`${platformPackage()}/package.json`);
  return path.join(path.dirname(pkgJson), exe);
}

export function sdkVersion(): string {
  try {
    return (require('@anthropic-ai/claude-agent-sdk/package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

export function runClaude(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 30_000,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      claudeExecutablePath(),
      args,
      { env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? Number((err as { code: number }).code) : 1) : 0;
        resolve({ stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')), code });
      },
    );
  });
}
