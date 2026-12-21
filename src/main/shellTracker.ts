// Changes made by shell commands (audit finding D).
//
// Claude Code's file checkpoints only cover its file tools (Write, Edit …). A
// shell command such as `rm`, `mv` or a code generator changes files without
// Claude Code noticing. Atelier therefore scans the project before and after
// each shell command and records what was added, changed or deleted. Before a
// file can be lost, its content is kept in a small content-addressed store per
// chat, so "Restore files" can bring it back.
//
// Limits (documented in SECURITY.md / FEATURE_COMPATIBILITY.md):
// - folders like node_modules, .git, build output are skipped;
// - files over MAX_FILE_BYTES and projects over MAX_FILES are listed but not kept;
// - commands started in the background change files after the scan;
// - a change is noticed through size, mtime, ctime and inode, and for recently
//   modified files through their content (coarse timestamps, see RACY_MS).
//
// Links are never followed (a linked folder is not scanned) and restoring never
// writes through a link. Paths are relative with forward slashes on every OS.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FileChange } from '../shared/types.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', '.venv', 'venv', '__pycache__', 'dist', 'build', 'out', '.next', 'target', '.turbo', '.cache']);
export const MAX_FILES = 20_000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_STORE_BYTES = 300 * 1024 * 1024;
const MAX_DIFF_LINES = 400;

interface Entry {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
}
const same = (a: Entry | undefined, b: Entry | undefined) => !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;
export type Scan = { files: Map<string, Entry>; truncated: boolean; at: number };
/**
 * File times have coarse resolution (about 15 ms on Windows, 2 s on FAT), so a
 * same-size rewrite in the same tick keeps every stat field. Like git's "racily
 * clean" check, files modified this close to when we looked at them are
 * compared by content instead of trusting their stat data.
 */
const RACY_MS = 2500;

/** Regular files under root (forward-slash relative paths). Links are not followed. */
export function scanTree(root: string, maxFiles = MAX_FILES): Scan {
  const at = Date.now();
  const files = new Map<string, Entry>();
  let truncated = false;
  const walk = (dir: string, rel: string) => {
    if (truncated) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const abs = path.join(dir, n);
      const r = rel ? `${rel}/${n}` : n;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(n)) walk(abs, r);
      } else if (st.isFile()) {
        if (files.size >= maxFiles) {
          truncated = true;
          return;
        }
        files.set(r, { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino });
      }
    }
  };
  walk(root, '');
  return { files, truncated, at };
}

/** Content-addressed copies of files, per chat, so shell changes can be undone. */
export class BlobStore {
  private used = 0;
  constructor(private dir: string) {}

  put(content: Buffer): string | null {
    const id = createHash('sha256').update(content).digest('hex');
    const f = path.join(this.dir, id);
    if (existsSync(f)) return id;
    if (this.used + content.length > MAX_STORE_BYTES) return null;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(f, content);
    this.used += content.length;
    return id;
  }

  get(id: string): Buffer | null {
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    try {
      return readFileSync(path.join(this.dir, id));
    } catch {
      return null;
    }
  }

  clear() {
    rmSync(this.dir, { recursive: true, force: true });
    this.used = 0;
  }
}

const isText = (b: Buffer) => !b.subarray(0, 8000).includes(0);

function lineDiff(rel: string, before: string | null, after: string | null): { diff: string; additions: number; deletions: number } {
  const a = before === null ? [] : before.split('\n');
  const b = after === null ? [] : after.split('\n');
  if (a.at(-1) === '') a.pop();
  if (b.at(-1) === '') b.pop();
  // simple, bounded diff: common prefix/suffix, the middle as removed/added
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const del = a.slice(s, a.length - e);
  const add = b.slice(s, b.length - e);
  const body = [...del.map((l) => `-${l}`), ...add.map((l) => `+${l}`)];
  const shown = body.slice(0, MAX_DIFF_LINES);
  if (body.length > shown.length) shown.push(`\\ … ${body.length - shown.length} more lines`);
  const header = `===================================================================\n--- ${before === null ? '/dev/null' : rel}\n+++ ${after === null ? '/dev/null' : rel}\n@@ -${s + 1},${del.length} +${s + 1},${add.length} @@\n`;
  return { diff: header + shown.join('\n') + '\n', additions: add.length, deletions: del.length };
}

export interface ShellChange extends FileChange {
  /** content before the command: blob id, null = file did not exist, undefined = not kept (too big) */
  before?: string | null;
}

const hashOf = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/**
 * One per running turn of a project chat. `before()` runs in PreToolUse of a
 * shell tool, `after()` in PostToolUse; the result is attached to the tool block.
 */
export class ShellTracker {
  private pending = new Map<string, Scan>();
  /** content of files as last seen (rel → blob id), filled lazily */
  private known = new Map<string, { entry: Entry; blob: string | null; at: number }>();

  constructor(
    private root: string,
    private store: BlobStore,
  ) {}

  /** remembers the content of `rel`; `content` when the caller already read it */
  private keep(rel: string, e: Entry, content?: Buffer | null) {
    const k = this.known.get(rel);
    if (content === undefined && k && same(k.entry, e) && e.mtimeMs < k.at - RACY_MS) return;
    const at = Date.now();
    let blob: string | null = null;
    if (e.size <= MAX_FILE_BYTES) {
      try {
        blob = this.store.put(content ?? readFileSync(path.join(this.root, rel)));
      } catch {
        blob = null;
      }
    }
    this.known.set(rel, { entry: e, blob, at });
  }

  before(toolUseId: string) {
    const scan = scanTree(this.root);
    // keep the current content of every file a command could delete or change
    for (const [rel, e] of scan.files) this.keep(rel, e);
    this.pending.set(toolUseId, scan);
  }

  after(toolUseId: string): ShellChange[] {
    const prev = this.pending.get(toolUseId);
    this.pending.delete(toolUseId);
    if (!prev) return [];
    const now = scanTree(this.root);
    const out: ShellChange[] = [];
    const read = (rel: string) => {
      try {
        return readFileSync(path.join(this.root, rel));
      } catch {
        return null;
      }
    };
    const addedHash = new Map<string, ShellChange>();
    for (const [rel, e] of prev.files) {
      const n = now.files.get(rel);
      const k = this.known.get(rel);
      if (!n && !k) continue; // deletion already reported by a parallel command
      const statSame = !!n && same(n, e);
      const racy = statSame && n!.size <= MAX_FILE_BYTES && n!.mtimeMs >= Math.min(prev.at, k?.at ?? prev.at) - RACY_MS;
      if (statSame && !racy) continue;
      if (n && !statSame && k && same(k.entry, n) && k.at - RACY_MS > n.mtimeMs) continue; // reported by a parallel command
      const cur = n && n.size <= MAX_FILE_BYTES ? read(rel) : null;
      if (n && cur && k?.blob && hashOf(cur) === k.blob) {
        if (!statSame) this.keep(rel, n, cur); // touched, same content
        continue;
      }
      if (racy && (!cur || !k)) continue;
      const old = k?.blob ? this.store.get(k.blob) : null;
      const canDiff = old !== null && isText(old) && (cur === null || isText(cur));
      const d = canDiff ? lineDiff(rel, old?.toString('utf8') ?? null, cur?.toString('utf8') ?? null) : { diff: `Binary or large file ${n ? 'changed' : 'deleted'}: ${rel}\n`, additions: 0, deletions: 0 };
      out.push({ path: rel, kind: n ? 'modified' : 'deleted', ...d, before: k ? k.blob ?? undefined : undefined });
      if (n) this.keep(rel, n, cur);
      else this.known.delete(rel);
    }
    for (const [rel, n] of now.files) {
      if (prev.files.has(rel)) continue;
      const kn = this.known.get(rel);
      if (kn && same(kn.entry, n)) continue; // already reported by a parallel command
      const cur = n.size <= MAX_FILE_BYTES ? read(rel) : null;
      const d = cur && isText(cur) ? lineDiff(rel, null, cur.toString('utf8')) : { diff: `New file: ${rel}\n`, additions: 0, deletions: 0 };
      const c: ShellChange = { path: rel, kind: 'added', ...d, before: null };
      out.push(c);
      if (cur) addedHash.set(hashOf(cur), c);
      this.keep(rel, n, cur);
    }
    // a deleted file whose exact content shows up as a new file was moved (mv, git mv, Rename-Item)
    for (const c of out) {
      if (c.kind !== 'deleted' || !c.before) continue;
      const to = addedHash.get(c.before);
      if (!to || to.renamedFrom) continue;
      to.renamedFrom = c.path;
      c.renamedTo = to.path;
      to.diff = `Renamed from ${c.path}\n`;
      c.diff = `Renamed to ${to.path}\n`;
      to.additions = to.deletions = c.additions = c.deletions = 0;
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }
}

/**
 * Undo shell changes: for every path, go back to the state before the first
 * change in `changes` (oldest first). Returns the paths it touched (or would touch).
 */
export function restoreShellChanges(root: string, store: BlobStore, changes: ShellChange[], dryRun: boolean): { restored: string[]; skipped: string[] } {
  const first = new Map<string, ShellChange>();
  for (const c of changes) if (!first.has(c.path)) first.set(c.path, c);
  const restored: string[] = [];
  const skipped: string[] = [];
  // removals before writes: on a case-insensitive file system (Windows, macOS)
  // `mv a.txt A.txt` must not delete the restored a.txt afterwards
  const ordered = [...first].sort(([, a], [, b]) => Number(b.before === null) - Number(a.before === null));
  for (const [rel, c] of ordered) {
    const abs = path.resolve(root, rel);
    const relCheck = path.relative(root, abs);
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      skipped.push(rel);
      continue;
    }
    if (c.before === undefined) {
      skipped.push(rel);
      continue;
    }
    if (c.before === null) {
      // the file did not exist before: remove it (only a regular file, never a link or folder)
      if (!dryRun) {
        try {
          if (lstatSync(abs).isFile()) rmSync(abs);
        } catch {
          /* already gone */
        }
      }
      restored.push(rel);
      continue;
    }
    const content = store.get(c.before);
    if (!content) {
      skipped.push(rel);
      continue;
    }
    if (!dryRun) {
      // never write through a link that could point outside the project
      let parent = path.dirname(abs);
      let linked = false;
      while (parent.length >= root.length && parent !== path.dirname(parent)) {
        try {
          if (lstatSync(parent).isSymbolicLink()) linked = true;
        } catch {
          /* does not exist yet */
        }
        if (path.relative(root, parent) === '') break;
        parent = path.dirname(parent);
      }
      try {
        if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) linked = true;
      } catch {
        /* ignore */
      }
      if (linked) {
        skipped.push(rel);
        continue;
      }
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    restored.push(rel);
  }
  return { restored, skipped };
}
