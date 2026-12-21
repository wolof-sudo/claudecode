// Read-only project helpers for the UI (file list, file search, CLAUDE.md).
// The agent itself reads and edits files through Claude Code's own tools.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FileEntry } from '../shared/types.js';

const IGNORE = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', 'release', 'dist-electron', '.turbo', '.cache', 'target']);
const MAX_FILES = 5000;

export function listProjectFiles(root: string): FileEntry[] {
  const out: FileEntry[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= MAX_FILES || depth > 12) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (IGNORE.has(e.name) || (e.name.startsWith('.') && e.name !== '.claude' && e.name !== '.github')) continue;
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (e.isDirectory()) {
        out.push({ path: rel, isDir: true });
        walk(abs, depth + 1);
      } else if (e.isFile()) out.push({ path: rel, isDir: false });
    }
  };
  walk(root, 0);
  return out;
}

export function readClaudeMd(root: string): string | null {
  const p = path.join(root, 'CLAUDE.md');
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

export function writeClaudeMd(root: string, content: string) {
  writeFileSync(path.join(root, 'CLAUDE.md'), content, 'utf8');
}

export function readProjectFile(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const relCheck = path.relative(root, abs);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) throw new Error('Path is outside the project');
  const buf = readFileSync(abs);
  if (buf.length > 1_000_000) return buf.subarray(0, 1_000_000).toString('utf8') + '\n… (truncated)';
  return buf.toString('utf8');
}
