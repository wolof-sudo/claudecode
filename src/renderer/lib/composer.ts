// Plain logic behind the message box, kept free of React and the store so it can be unit-tested.
import type { Block, EffortChoice, FileEntry, ModelOption } from '../../shared/types';

export const MAX_ATTACHMENTS = 20;

export interface Draft {
  text: string;
  attachments: string[];
}
export const EMPTY_DRAFT: Draft = { text: '', attachments: [] };
export const isEmptyDraft = (d: Draft | undefined) => !d || (!d.text.trim() && d.attachments.length === 0);

/** Puts unsent messages back into a draft, in front of whatever was typed since. Nothing is dropped. */
export function restoreIntoDraft(current: Draft | undefined, unsent: Draft[]): Draft {
  const all = [...unsent, ...(current ? [current] : [])];
  return {
    text: all.map((d) => d.text).filter((t) => t.trim()).join('\n\n'),
    attachments: [...new Set(all.flatMap((d) => d.attachments))],
  };
}

/** The live blocks after an update that carries only the blocks from `from` on. */
export function applyBlocks(prev: Block[], from: number, blocks: Block[]): Block[] {
  return [...prev.slice(0, from), ...blocks];
}

export function currentModel(models: ModelOption[], model: string | null): ModelOption | undefined {
  return models.find((m) => m.value === (model ?? 'default')) ?? models.find((m) => m.value === 'default');
}

/** The saved effort, or 'default' when the chosen model is known not to offer it. */
export function effortFor(models: ModelOption[], model: string | null, effort: EffortChoice): EffortChoice {
  if (effort === 'default') return effort;
  const m = currentModel(models, model);
  if (!m) return effort; // the list is not loaded: let Claude Code decide
  return m.supportsEffort && m.effortLevels.includes(effort) ? effort : 'default';
}

/** The "@…" the caret is in, or null. An @ inside a word (an e-mail address) does not count. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|[\s(])@([^\s@"]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[1].length - 1, query: m[1] } : null;
}

export function insertMention(text: string, start: number, caret: number, file: string): { text: string; caret: number } {
  const ref = `${/\s/.test(file) ? `@"${file}"` : `@${file}`} `;
  const rest = text.slice(caret).replace(/^ /, '');
  return { text: text.slice(0, start) + ref + rest, caret: start + ref.length };
}

/** Best matches first: file name starts with the query, then contains it, then the path contains it. */
export function rankFiles(files: FileEntry[], query: string, max: number): FileEntry[] {
  const q = query.toLowerCase().replace(/\\/g, '/').replace(/^\.\//, '');
  const scored: { f: FileEntry; score: number }[] = [];
  for (const f of files) {
    const p = f.path.toLowerCase();
    const name = p.slice(p.lastIndexOf('/') + 1);
    const score = !q ? p.split('/').length : name === q ? 0 : name.startsWith(q) ? 1 : p.startsWith(q) ? 2 : name.includes(q) ? 3 : p.includes(q) ? 4 : -1;
    if (score >= 0) scored.push({ f, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.f.path.length - b.f.path.length || a.f.path.localeCompare(b.f.path))
    .slice(0, max)
    .map((s) => s.f);
}
