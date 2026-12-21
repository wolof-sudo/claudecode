// Locates the unmodified Claude Code binary that ships with the Agent SDK
// (@anthropic-ai/claude-agent-sdk-<platform>-<arch>) and runs CLI commands with it.
import { app } from 'electron';
import { spawn } from 'node:child_process';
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
  opts: { cwd?: string; input?: string } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code: number, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr + extra, code });
    };
    let child;
    try {
      // No shell: arguments are passed as an array, never interpolated.
      child = spawn(claudeExecutablePath(), args, { env, cwd: opts.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ stdout: '', stderr: (e as Error).message, code: 1 });
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      finish(124, `\nTimed out after ${Math.round(timeoutMs / 1000)} s`);
    }, timeoutMs);
    const cap = 8 * 1024 * 1024;
    // decode as a stream: a chunk can end in the middle of a multi-byte character (ü, é, emoji)
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      if (stdout.length < cap) stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      if (stderr.length < cap) stderr += d;
    });
    child.on('error', (e) => finish(1, e.message));
    child.on('close', (code) => finish(code ?? 1));
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.input ?? '');
  });
}
