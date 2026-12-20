import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});

export function tmp(prefix = 'atelier-unit-'): string {
  const d = mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(d);
  return d;
}

export function write(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Directory link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
export function linkDir(target: string, at: string) {
  mkdirSync(path.dirname(at), { recursive: true });
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
}

export function memKv() {
  const m = new Map<string, string>();
  return {
    map: m,
    getKv: (k: string) => m.get(k) ?? null,
    setKv: (k: string, v: string) => void m.set(k, v),
    deleteKv: (k: string) => void m.delete(k),
  };
}
