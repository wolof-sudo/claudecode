import { describe, expect, it } from 'vitest';
import type { Block, ModelOption } from '../../src/shared/types';
import { applyBlocks, effortFor, insertMention, mentionAt, rankFiles, restoreIntoDraft } from '../../src/renderer/lib/composer';

const f = (path: string, isDir = false) => ({ path, isDir });

describe('@ mentions', () => {
  it('finds the mention the caret is in', () => {
    expect(mentionAt('look at @src/ma', 15)).toEqual({ start: 8, query: 'src/ma' });
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionAt('see (@a', 7)).toEqual({ start: 5, query: 'a' });
    expect(mentionAt('@one and more', 13)).toBeNull();
    expect(mentionAt('@one and more', 4)).toEqual({ start: 0, query: 'one' });
  });
  it('ignores e-mail addresses', () => expect(mentionAt('mail me@example.com', 19)).toBeNull());
  it('inserts the path at the caret and quotes paths with spaces', () => {
    expect(insertMention('look at @ma please', 8, 11, 'src/main.ts')).toEqual({ text: 'look at @src/main.ts please', caret: 21 });
    expect(insertMention('@m', 0, 2, 'my docs/a.md').text).toBe('@"my docs/a.md" ');
  });
  it('ranks file names before paths', () => {
    const files = [f('main/util.ts'), f('src/domain.ts'), f('src/main.ts'), f('main', true), f('README.md')];
    expect(rankFiles(files, 'main', 8).map((x) => x.path)).toEqual(['main', 'src/main.ts', 'main/util.ts', 'src/domain.ts']);
    expect(rankFiles(files, 'SRC\\ma', 8).map((x) => x.path)).toEqual(['src/main.ts']);
    expect(rankFiles(files, '', 2)).toHaveLength(2);
    expect(rankFiles(files, 'nope', 8)).toEqual([]);
  });
});

describe('drafts', () => {
  it('puts unsent messages back in front of what was typed since', () => {
    const d = restoreIntoDraft({ text: 'typed since', attachments: ['/b'] }, [{ text: 'first', attachments: ['/a'] }, { text: 'second', attachments: ['/b'] }]);
    expect(d).toEqual({ text: 'first\n\nsecond\n\ntyped since', attachments: ['/a', '/b'] });
    expect(restoreIntoDraft(undefined, [{ text: 'x', attachments: [] }]).text).toBe('x');
  });
});

describe('live blocks', () => {
  it('replaces the tail and keeps the identity of unchanged blocks', () => {
    const a: Block = { type: 'text', text: 'a' };
    const next = applyBlocks([a, { type: 'text', text: 'b' }], 1, [{ type: 'text', text: 'bc' }]);
    expect(next).toEqual([a, { type: 'text', text: 'bc' }]);
    expect(next[0]).toBe(a);
  });
});

describe('thinking effort', () => {
  const m = (value: string, effortLevels: string[]): ModelOption => ({ value, displayName: value, description: '', supportsEffort: effortLevels.length > 0, effortLevels });
  const models = [m('default', ['low', 'high', 'max']), m('small', []), m('mid', ['low', 'high'])];
  it('falls back when the model does not offer the saved level', () => {
    expect(effortFor(models, null, 'max')).toBe('max');
    expect(effortFor(models, 'mid', 'max')).toBe('default');
    expect(effortFor(models, 'mid', 'high')).toBe('high');
    expect(effortFor(models, 'small', 'low')).toBe('default');
  });
  it('keeps the choice while the model list is unknown', () => expect(effortFor([], 'mid', 'max')).toBe('max'));
});
