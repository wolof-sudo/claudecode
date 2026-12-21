// Read-only project helpers for the UI (file list, file search, CLAUDE.md).
// The agent itself reads and edits files through Claude Code's own tools.
import { createHash } from 'node:crypto';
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

// Project files through which Claude Code can start programs without a
// permission prompt (hooks, MCP servers, plugins, helper commands).
const EXECUTABLE_CONFIG = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json'];

/**
 * Lists the executable Claude Code configuration files of a project and a hash
 * of their content. hash is null when there are none. Used for the trust gate.
 */
export function projectExecutableConfig(root: string): { files: string[]; hash: string | null } {
  const h = createHash('sha256');
  const files: string[] = [];
  for (const rel of EXECUTABLE_CONFIG) {
    const abs = path.join(root, ...rel.split('/'));
    if (!existsSync(abs)) continue;
    files.push(rel);
    h.update(rel).update('\0');
    try {
      h.update(readFileSync(abs));
    } catch {
      h.update('<unreadable>');
    }
    h.update('\0');
  }
  return { files, hash: files.length ? h.digest('hex') : null };
}

export function readProjectFile(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const relCheck = path.relative(root, abs);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) throw new Error('Path is outside the project');
  const buf = readFileSync(abs);
  if (buf.length > 1_000_000) return buf.subarray(0, 1_000_000).toString('utf8') + '\n… (truncated)';
  return buf.toString('utf8');
}
