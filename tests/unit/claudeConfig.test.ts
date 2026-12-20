import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertSafeName,
  frontMatterLines,
  isInside,
  parseFrontMatter,
  parseList,
  readJson,
  safeJoin,
  serializeFrontMatter,
  settingsFile,
  updateJson,
  userConfigDir,
} from '../../src/main/claudeConfig';
import { linkDir, tmp, write } from './helpers';

describe('names', () => {
  it.each(['review', 'my-skill', 'a.b_c', 'X1'])('accepts %s', (n) => expect(assertSafeName(n)).toBe(n));
  it.each(['', '../x', 'a/b', 'a\\b', '.hidden', 'con', 'NUL.txt', 'com1', 'trail.', 'trail ', 'x'.repeat(65), 'a..b', '-flag'])(
    'rejects %j',
    (n) => expect(() => assertSafeName(n)).toThrow(),
  );
});

describe('paths', () => {
  it('isInside handles posix and win32 paths', () => {
    expect(isInside('/p', '/p/a/b', path.posix)).toBe(true);
    expect(isInside('/p', '/p2', path.posix)).toBe(false);
    expect(isInside('/p', '/p/../q', path.posix)).toBe(false);
    expect(isInside('C:\\p', 'C:\\p\\a', path.win32)).toBe(true);
    expect(isInside('C:\\p', 'D:\\p\\a', path.win32)).toBe(false);
    expect(isInside('C:\\p', 'c:\\P\\a', path.win32)).toBe(true); // Windows paths are case-insensitive
    expect(isInside('C:\\p', 'C:\\p\\..\\q', path.win32)).toBe(false);
  });

  it('safeJoin refuses .. , absolute paths and NUL', () => {
    const root = tmp();
    expect(safeJoin(root, 'a/b.md')).toBe(path.join(root, 'a', 'b.md'));
    expect(() => safeJoin(root, '../x')).toThrow();
    expect(() => safeJoin(root, path.resolve(root, '..', 'x'))).toThrow();
    expect(() => safeJoin(root, 'a\0b')).toThrow();
  });

  it('safeJoin refuses a symlink/junction that leads outside the root', () => {
    const root = tmp();
    const outside = tmp();
    linkDir(outside, path.join(root, 'skills', 'evil'));
    expect(() => safeJoin(root, 'skills/evil/SKILL.md')).toThrow(/link/);
    // a link that stays inside is fine
    write(path.join(root, 'real', 'x.md'), 'x');
    linkDir(path.join(root, 'real'), path.join(root, 'inside'));
    expect(safeJoin(root, 'inside/x.md')).toBe(path.join(root, 'inside', 'x.md'));
  });

  it('settings files and CLAUDE_CONFIG_DIR', () => {
    const env = { HOME: '/home/u', USERPROFILE: 'C:\\Users\\u' };
    expect(settingsFile('project', '/proj', env)).toBe(path.join('/proj', '.claude', 'settings.json'));
    expect(settingsFile('local', '/proj', env)).toBe(path.join('/proj', '.claude', 'settings.local.json'));
    expect(() => settingsFile('project', null, env)).toThrow();
    expect(userConfigDir({ ...env, CLAUDE_CONFIG_DIR: '/cfg' })).toBe(path.resolve('/cfg'));
  });
});

describe('json', () => {
  it('reads files with a BOM and refuses to overwrite invalid JSON', () => {
    const d = tmp();
    const f = path.join(d, 's.json');
    write(f, '\uFEFF{"a":1}');
    expect(readJson(f)).toEqual({ a: 1 });
    updateJson(f, (c) => ({ ...c, b: 2 }));
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({ a: 1, b: 2 });
    write(f, '{ broken');
    expect(() => updateJson(f, (c) => c)).toThrow();
    expect(readFileSync(f, 'utf8')).toBe('{ broken'); // untouched
  });
});

describe('front matter', () => {
  const doc = [
    '---',
    'name: review',
    'description: "Reviews code: carefully"',
    'color: blue',
    'hooks:',
    '  PreToolUse:',
    '    - matcher: Bash',
    'tools:',
    '  - Read',
    '  - Grep',
    '---',
    'Body text',
    '',
  ].join('\r\n');

  it('parses simple keys and keeps block keys verbatim', () => {
    const fm = parseFrontMatter(doc);
    expect(fm.data).toMatchObject({ name: 'review', description: 'Reviews code: carefully', color: 'blue' });
    expect(fm.extra).toEqual(['hooks:', '  PreToolUse:', '    - matcher: Bash', 'tools:', '  - Read', '  - Grep']);
    expect(fm.body.trim()).toBe('Body text');
  });

  it('round-trips: edited keys replaced, everything else kept (incl. simple keys like color)', () => {
    const out = serializeFrontMatter({ name: 'review', description: 'New: text', model: undefined }, 'New body\n', frontMatterLines(doc));
    const fm = parseFrontMatter(out);
    expect(fm.data.description).toBe('New: text');
    expect(fm.data.color).toBe('blue');
    expect(out).toContain('hooks:\n  PreToolUse:\n    - matcher: Bash');
    expect(out.match(/^name:/gm)).toHaveLength(1);
    expect(fm.body).toBe('New body\n');
  });

  it('clearing an edited key removes the old value', () => {
    const src = '---\nname: a\nmodel: opus\n---\nx\n';
    const out = serializeFrontMatter({ name: 'a', model: undefined }, 'x\n', frontMatterLines(src));
    expect(out).not.toContain('model');
  });

  it('refuses multi-line values (no front-matter injection)', () => {
    expect(() => serializeFrontMatter({ description: 'a\nhooks: evil' }, '')).toThrow();
  });

  it('quotes values YAML would misread', () => {
    for (const v of ['true', '123', '- x', 'a: b', '#c', '']) {
      const out = serializeFrontMatter({ name: 'n', description: v || 'x' }, '');
      expect(parseFrontMatter(out).data.description).toBe(v || 'x');
    }
  });

  it('parseList', () => {
    expect(parseList('Read, Grep')).toEqual(['Read', 'Grep']);
    expect(parseList('[Read, "Bash(git *)"]')).toEqual(['Read', 'Bash(git *)']);
    expect(parseList(undefined)).toEqual([]);
  });
});
