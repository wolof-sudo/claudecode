// Shell change tracking (audit D): real commands through the platform's shells.
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, symlinkSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BlobStore, ShellTracker, restoreShellChanges, scanTree, type ShellChange } from '../../src/main/shellTracker';
import { linkDir, tmp, write } from './helpers';

const win = process.platform === 'win32';
/** runs a command the way a POSIX shell (Linux/macOS) or cmd.exe (Windows) would */
const sh = (cwd: string, unix: string, cmd: string) => execSync(win ? cmd : unix, { cwd, stdio: 'pipe', shell: win ? 'cmd.exe' : '/bin/sh' });
const hasPwsh = (() => {
  for (const exe of win ? ['powershell.exe', 'pwsh.exe'] : ['pwsh']) {
    try {
      execFileSync(exe, ['-NoProfile', '-Command', 'exit 0'], { stdio: 'ignore' });
      return exe;
    } catch {
      /* not installed */
    }
  }
  return null;
})();
const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function setup() {
  const root = tmp('atelier-shell-');
  const store = new BlobStore(path.join(tmp('atelier-blobs-'), 'b'));
  write(path.join(root, 'src', 'a.txt'), 'one\ntwo\n');
  write(path.join(root, 'notes', 'hello.txt'), 'hello\n');
  return { root, store, tracker: new ShellTracker(root, store) };
}

function run(t: ShellTracker, id: string, fn: () => void): ShellChange[] {
  t.before(id);
  fn();
  return t.after(id);
}

const summary = (c: ShellChange[]) => c.map((x) => `${x.kind}:${x.path}${x.renamedFrom ? `<${x.renamedFrom}` : ''}${x.renamedTo ? `>${x.renamedTo}` : ''}`);

describe('ShellTracker', () => {
  it('detects a deletion and restores it', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () => sh(root, 'rm notes/hello.txt', 'del notes\\hello.txt'));
    expect(summary(ch)).toEqual(['deleted:notes/hello.txt']);
    expect(ch[0].deletions).toBe(1);
    expect(existsSync(path.join(root, 'notes', 'hello.txt'))).toBe(false);
    const r = restoreShellChanges(root, store, ch, false);
    expect(r).toEqual({ restored: ['notes/hello.txt'], skipped: [] });
    expect(readFileSync(path.join(root, 'notes', 'hello.txt'), 'utf8')).toBe('hello\n');
  });

  it('detects created and modified files with a diff; restore removes and reverts them', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () => sh(root, 'echo three >> src/a.txt && echo new > src/b.txt', 'echo three>> src\\a.txt && echo new> src\\b.txt'));
    expect(summary(ch)).toEqual(['modified:src/a.txt', 'added:src/b.txt']);
    expect(ch[0].additions).toBe(1);
    expect(ch[0].diff).toContain('+three');
    restoreShellChanges(root, store, ch, false);
    expect(readFileSync(path.join(root, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(existsSync(path.join(root, 'src', 'b.txt'))).toBe(false);
  });

  it('a move is reported as a rename and can be undone', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () => sh(root, 'mv notes/hello.txt notes/bye.txt', 'move notes\\hello.txt notes\\bye.txt'));
    expect(summary(ch)).toEqual(['added:notes/bye.txt<notes/hello.txt', 'deleted:notes/hello.txt>notes/bye.txt']);
    restoreShellChanges(root, store, ch, false);
    expect(existsSync(path.join(root, 'notes', 'bye.txt'))).toBe(false);
    expect(readFileSync(path.join(root, 'notes', 'hello.txt'), 'utf8')).toBe('hello\n');
  });

  it('a case-only rename restores correctly on case-insensitive file systems', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () => sh(root, 'mv notes/hello.txt notes/Hello.txt', 'ren notes\\hello.txt Hello.txt'));
    expect(ch.map((c) => c.path).sort()).toEqual(['notes/Hello.txt', 'notes/hello.txt']);
    restoreShellChanges(root, store, ch, false);
    expect(scanTree(root).files.has('notes/hello.txt')).toBe(true);
    expect(readFileSync(path.join(root, 'notes', 'hello.txt'), 'utf8')).toBe('hello\n');
  });

  it.runIf(!!hasPwsh)('PowerShell commands (Set-Content, Remove-Item, Rename-Item)', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () =>
      execFileSync(hasPwsh!, ['-NoProfile', '-Command', "Set-Content -Path src/a.txt -Value 'replaced'; Remove-Item notes/hello.txt; New-Item -ItemType File -Path src/c.txt | Out-Null; Rename-Item src/c.txt d.txt"], { cwd: root, stdio: 'pipe' }),
    );
    expect(summary(ch)).toEqual(['modified:src/a.txt', 'added:src/d.txt', 'deleted:notes/hello.txt'].sort((a, b) => a.split(':')[1].localeCompare(b.split(':')[1])));
    restoreShellChanges(root, store, ch, false);
    expect(readFileSync(path.join(root, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(existsSync(path.join(root, 'notes', 'hello.txt'))).toBe(true);
    expect(existsSync(path.join(root, 'src', 'd.txt'))).toBe(false);
  });

  it.runIf(win)('cmd.exe commands (echo >, del, ren, type >)', () => {
    const { root, store, tracker } = setup();
    const ch = run(tracker, 't1', () => execSync('echo fresh> src\\new.txt && del notes\\hello.txt && ren src\\a.txt b.txt && type src\\new.txt > src\\out.txt', { cwd: root, shell: 'cmd.exe', stdio: 'pipe' }));
    expect(summary(ch)).toEqual(['deleted:notes/hello.txt', 'deleted:src/a.txt>src/b.txt', 'added:src/b.txt<src/a.txt', 'added:src/new.txt', 'added:src/out.txt']);
    restoreShellChanges(root, store, ch, false);
    expect(scanTree(root).files.size).toBe(2);
  });

  it.runIf(hasGit)('git operations (checkout, mv, rm)', () => {
    const { root, store, tracker } = setup();
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { cwd: root, stdio: 'pipe' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'init');
    write(path.join(root, 'src', 'a.txt'), 'local edit\n');
    tracker.before('warm');
    tracker.after('warm');
    const ch = run(tracker, 't1', () => {
      git('checkout', '--', 'src/a.txt');
      git('mv', 'notes/hello.txt', 'notes/moved.txt');
    });
    expect(summary(ch)).toEqual(['modified:src/a.txt', 'added:notes/moved.txt<notes/hello.txt', 'deleted:notes/hello.txt>notes/moved.txt'].sort((a, b) => a.split(/[:<>]/)[1].localeCompare(b.split(/[:<>]/)[1])));
    expect(ch.find((c) => c.path === 'src/a.txt')!.diff).toContain('-local edit');
    // nothing inside .git is reported
    expect(ch.some((c) => c.path.startsWith('.git/'))).toBe(false);
    const ch2 = run(tracker, 't2', () => git('rm', '-qf', 'notes/moved.txt'));
    expect(summary(ch2)).toEqual(['deleted:notes/moved.txt']);
    // restoring both, oldest first, brings back the state before t1
    restoreShellChanges(root, store, [...ch, ...ch2], false);
    expect(readFileSync(path.join(root, 'src', 'a.txt'), 'utf8')).toBe('local edit\n');
    expect(existsSync(path.join(root, 'notes', 'hello.txt'))).toBe(true);
    expect(existsSync(path.join(root, 'notes', 'moved.txt'))).toBe(false);
  });

  it('rapid consecutive changes: each command reports its own change; restore goes back to the oldest state', () => {
    const { root, store, tracker } = setup();
    const all: ShellChange[] = [];
    // same size each time and faster than the file system's timestamp tick (about 15 ms on Windows)
    for (let i = 0; i < 20; i++) {
      const ch = run(tracker, `t${i}`, () => write(path.join(root, 'src', 'a.txt'), `v${i}\n`));
      expect(summary(ch)).toEqual(['modified:src/a.txt']);
      all.push(...ch);
    }
    restoreShellChanges(root, store, all, false);
    expect(readFileSync(path.join(root, 'src', 'a.txt'), 'utf8')).toBe('one\ntwo\n');
  });

  it('parallel commands do not report the same change twice', () => {
    const { root, tracker } = setup();
    tracker.before('A');
    tracker.before('B');
    sh(root, 'rm notes/hello.txt && echo x > src/n.txt', 'del notes\\hello.txt && echo x> src\\n.txt');
    const a = tracker.after('A');
    const b = tracker.after('B');
    expect(summary(a)).toEqual(['deleted:notes/hello.txt', 'added:src/n.txt']);
    expect(b).toEqual([]);
  });

  it('a same-size rewrite that keeps the timestamps is still noticed (coarse file times)', () => {
    const { root, tracker } = setup();
    const f = path.join(root, 'src', 'a.txt');
    const st = statSync(f);
    const ch = run(tracker, 't1', () => {
      write(f, 'ONE\ntwo\n');
      utimesSync(f, st.atime, st.mtime);
    });
    expect(summary(ch)).toEqual(['modified:src/a.txt']);
    // and nothing is reported again afterwards
    expect(run(tracker, 't2', () => undefined)).toEqual([]);
  });

  it('touching a file without changing it is not a change', () => {
    const { root, tracker } = setup();
    const ch = run(tracker, 't1', () => write(path.join(root, 'src', 'a.txt'), 'one\ntwo\n'));
    expect(ch).toEqual([]);
  });

  it('skips node_modules and .git, does not follow links, and never restores through a link', () => {
    const { root, store, tracker } = setup();
    const outside = tmp('atelier-outside-');
    write(path.join(outside, 'secret.txt'), 'outside\n');
    linkDir(outside, path.join(root, 'linked'));
    const ch = run(tracker, 't1', () => {
      write(path.join(root, 'node_modules', 'x', 'i.js'), 'x');
      write(path.join(root, '.git', 'HEAD'), 'x');
      write(path.join(outside, 'secret.txt'), 'changed\n');
    });
    expect(ch).toEqual([]);
    // a forged change list cannot make restore write outside the project
    const forged: ShellChange[] = [
      { path: 'linked/secret.txt', kind: 'deleted', diff: '', additions: 0, deletions: 0, before: store.put(Buffer.from('pwned'))! },
      { path: '../escape.txt', kind: 'deleted', diff: '', additions: 0, deletions: 0, before: store.put(Buffer.from('pwned'))! },
    ];
    const r = restoreShellChanges(root, store, forged, false);
    expect(r.restored).toEqual([]);
    expect(r.skipped.sort()).toEqual(['../escape.txt', 'linked/secret.txt']);
    expect(readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('changed\n');
    expect(existsSync(path.join(root, '..', 'escape.txt'))).toBe(false);
  });

  it.runIf(!win)('a file link that replaces a file is not written through on restore', () => {
    const { root, store, tracker } = setup();
    const outside = tmp('atelier-outside-');
    write(path.join(outside, 'target.txt'), 'outside\n');
    const ch = run(tracker, 't1', () => {
      sh(root, 'rm src/a.txt', 'del src\\a.txt');
      symlinkSync(path.join(outside, 'target.txt'), path.join(root, 'src', 'a.txt'));
    });
    expect(summary(ch)).toEqual(['deleted:src/a.txt']);
    const r = restoreShellChanges(root, store, ch, false);
    expect(r.skipped).toEqual(['src/a.txt']);
    expect(readFileSync(path.join(outside, 'target.txt'), 'utf8')).toBe('outside\n');
  });

  it('large directories: 5,000 files scan quickly, unchanged files are not read again', () => {
    const { root, tracker } = setup();
    for (let i = 0; i < 5000; i++) write(path.join(root, 'big', `d${i % 50}`, `f${i}.txt`), `file ${i}\n`);
    const t0 = performance.now();
    tracker.before('warm');
    tracker.after('warm');
    const first = performance.now() - t0;
    const t1 = performance.now();
    const ch = run(tracker, 't1', () => write(path.join(root, 'big', 'd7', 'f7.txt'), 'changed\n'));
    const second = performance.now() - t1;
    expect(summary(ch)).toEqual(['modified:big/d7/f7.txt']);
    // generous bounds for slow CI machines; the point is "seconds, not minutes"
    console.log(`5,000 files: first scan ${Math.round(first)} ms, rescan with one change ${Math.round(second)} ms`);
    expect(first).toBeLessThan(20_000);
    expect(second).toBeLessThan(10_000);
  }, 120_000);

  it('stops at the file limit and says so', () => {
    const { root } = setup();
    for (let i = 0; i < 30; i++) write(path.join(root, 'many', `f${i}`), 'x');
    expect(scanTree(root, 10).truncated).toBe(true);
    expect(scanTree(root, 10).files.size).toBe(10);
  });

  it('files too large to keep are listed but reported as not restorable', () => {
    const { root, store, tracker } = setup();
    write(path.join(root, 'huge.bin'), 'x'.repeat(2 * 1024 * 1024 + 1));
    const ch = run(tracker, 't1', () => sh(root, 'rm huge.bin', 'del huge.bin'));
    expect(summary(ch)).toEqual(['deleted:huge.bin']);
    expect(ch[0].before).toBeUndefined();
    expect(restoreShellChanges(root, store, ch, true)).toEqual({ restored: [], skipped: ['huge.bin'] });
  });

  it('BlobStore refuses ids that are not hashes', () => {
    const store = new BlobStore(tmp());
    expect(store.get('../../etc/passwd')).toBeNull();
    const id = store.put(Buffer.from('x'))!;
    expect(store.get(id)?.toString()).toBe('x');
  });
});
