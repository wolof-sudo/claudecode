// In-memory diagnostics log (hooks, MCP, plugins, Claude Code errors, trust
// decisions). Kept small and never written to disk; secrets are not logged:
// hook output is truncated and only what Claude Code itself reports is shown.
import type { DiagEntry } from '../shared/types.js';

const MAX = 500;
const MAX_TEXT = 4000;

export class Diagnostics {
  private entries: DiagEntry[] = [];
  private seq = 0;

  constructor(private onEntry: (e: DiagEntry) => void = () => undefined) {}

  add(e: Omit<DiagEntry, 'id' | 'at'>): DiagEntry {
    const entry: DiagEntry = {
      ...e,
      id: ++this.seq,
      at: Date.now(),
      text: redactSecrets(e.text).slice(0, MAX_TEXT),
      detail: e.detail ? redactSecrets(e.detail).slice(0, MAX_TEXT) : undefined,
    };
    this.entries.push(entry);
    if (this.entries.length > MAX) this.entries.splice(0, this.entries.length - MAX);
    this.onEntry(entry);
    return entry;
  }

  list(): DiagEntry[] {
    return [...this.entries];
  }

  clear() {
    this.entries = [];
  }
}

/** Masks things that look like Anthropic keys or bearer tokens in free text. */
export function redactSecrets(s: string): string {
  return s
    .replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-•••')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1•••')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*)\S{6,}/gi, '$1•••');
}
