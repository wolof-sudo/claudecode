// Diagnostics: what Claude Code reported while Atelier was running (hook runs,
// MCP connection failures, plugin load errors, stderr warnings, trust decisions).
// Kept in memory only; secrets are masked in the main process.
import { useState } from 'react';
import type { DiagEntry } from '../../../shared/types';
import { api } from '../../api';
import { setState, useStore } from '../../store';
import { Button, Segmented, cx } from '../ui';
import { Card, Empty, SectionHeader, rowCls } from './common';

type Filter = 'all' | DiagEntry['source'];

export function DiagnosticsSection() {
  const entries = useStore((s) => s.diagnostics);
  const [filter, setFilter] = useState<Filter>('all');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const shown = entries
    .filter((e) => (filter === 'all' || e.source === filter) && (!errorsOnly || e.level !== 'info'))
    .slice(-200)
    .reverse();

  return (
    <div>
      <SectionHeader
        right={
          <>
            <Segmented
              label="Source"
              value={filter}
              options={[
                ['all', 'All'],
                ['hook', 'Hooks'],
                ['mcp', 'MCP'],
                ['plugin', 'Plugins'],
                ['claude', 'Claude Code'],
                ['trust', 'Trust'],
              ]}
              onChange={setFilter}
            />
            <Button size="sm" variant={errorsOnly ? 'secondary' : 'ghost'} aria-pressed={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}>
              Problems only
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!entries.length}
              onClick={async () => {
                await api.diag.clear();
                setState({ diagnostics: [] });
              }}
            >
              Clear
            </Button>
          </>
        }
      />
      {shown.length === 0 ? (
        <Empty mascot="happy">Nothing to show. Hook runs, MCP problems and plugin errors appear here while you chat.</Empty>
      ) : (
        <Card>
          {shown.map((e) => (
            <div key={e.id} className={cx(rowCls, 'py-2.5')}>
              <div className="flex items-baseline gap-2 text-xs">
                <span className={cx('w-12 shrink-0 font-medium uppercase tracking-wide text-2xs', e.level === 'error' ? 'text-bad' : e.level === 'warn' ? 'text-warn' : 'text-faint')}>{e.level}</span>
                <span className="w-14 shrink-0 text-2xs text-faint">{e.source}</span>
                <span className="min-w-0 flex-1 break-words text-fg">{e.text}</span>
                <span className="shrink-0 text-2xs text-faint">{new Date(e.at).toLocaleTimeString()}</span>
              </div>
              {e.detail && <pre className="scroll-thin ml-[7.5rem] mt-1 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-2xs text-muted">{e.detail}</pre>}
            </div>
          ))}
        </Card>
      )}
      <p className="mt-3 text-2xs text-faint">Kept in memory for this app session only (last 500 entries). Things that look like keys or tokens are masked.</p>
    </div>
  );
}
