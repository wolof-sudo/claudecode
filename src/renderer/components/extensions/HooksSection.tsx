// Hooks: shell commands Claude Code runs on events (before/after a tool, when a
// prompt is sent, when a session starts …). Stored in the "hooks" key of
// settings.json. Atelier edits command hooks and keeps every other hook type as
// it is. Adding a command always needs a native confirmation (main process).
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { HOOK_EVENT_NAMES, type HookEntry, type HooksFile, type SettingsScopeChoice } from '../../../shared/types';
import { api } from '../../api';
import { configChanged, toast, useStore } from '../../store';
import { Button, Dropdown, IconButton, Segmented, cx } from '../ui';
import { Card, Empty, Field, ProjectPicker, RestrictedNote, SectionHeader, Spinner, attempt, inputCls, rowCls, useScopeProject } from './common';

const EVENT_HINT: Record<string, string> = {
  PreToolUse: 'Before a tool runs. Exit code 2 blocks the tool call.',
  PostToolUse: 'After a tool succeeded, e.g. run a formatter after Edit|Write.',
  PostToolUseFailure: 'After a tool failed.',
  UserPromptSubmit: 'When you send a message, before Claude sees it.',
  Notification: 'When Claude Code sends a notification.',
  Stop: 'When Claude finishes its answer.',
  SubagentStart: 'When a subagent starts.',
  SubagentStop: 'When a subagent finishes.',
  SessionStart: 'When a session starts or resumes.',
  SessionEnd: 'When a session ends.',
  PreCompact: 'Before the conversation is compacted.',
  PostCompact: 'After the conversation was compacted.',
  PermissionRequest: 'When a permission prompt would be shown.',
  PermissionDenied: 'When a tool call was denied.',
  InstructionsLoaded: 'When CLAUDE.md or rules files are loaded.',
  ConfigChange: 'When a settings file changes.',
  CwdChanged: 'When the working directory changes.',
  FileChanged: 'When a watched file changes.',
};
const MATCHER_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'SubagentStart', 'SubagentStop', 'SessionStart', 'PreCompact', 'Notification']);

type Edit = { index: number | null; hook: HookEntry };

export function HooksSection() {
  const [pid, setPid] = useScopeProject();
  const [scope, setScope] = useState<SettingsScopeChoice>('user');
  const [file, setFile] = useState<HooksFile | null>(null);
  const [hooks, setHooks] = useState<HookEntry[]>([]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [saving, setSaving] = useState(false);
  const allDiag = useStore((s) => s.diagnostics);
  const diag = allDiag.filter((d) => d.source === 'hook').slice(-8).reverse();
  const sc: SettingsScopeChoice = pid ? scope : 'user';

  const load = async () => {
    setFile(null);
    const f = await attempt(() => api.hooks.read(sc === 'user' ? null : pid, sc));
    if (f) {
      setFile(f);
      setHooks(f.hooks);
    }
  };
  useEffect(() => {
    setEdit(null);
    void load();
  }, [pid, sc]);

  const dirty = file ? JSON.stringify(file.hooks) !== JSON.stringify(hooks) : false;

  const save = async () => {
    setSaving(true);
    const r = await attempt(() => api.hooks.write(sc === 'user' ? null : pid, sc, hooks));
    setSaving(false);
    if (r?.ok) {
      configChanged();
      await load();
    } else if (r) toast(r.message === 'Cancelled' ? 'Not saved' : r.message);
  };

  const commit = (e: Edit) => {
    setHooks((list) => (e.index === null ? [...list, e.hook] : list.map((h, i) => (i === e.index ? e.hook : h))));
    setEdit(null);
  };

  return (
    <div>
      <SectionHeader
        desc={file ? <span className="font-mono text-2xs">{file.path}</span> : null}
        right={
          <>
            {pid && (
              <Segmented
                label="Settings file"
                value={scope}
                options={[
                  ['user', 'Global'],
                  ['project', 'Project'],
                  ['local', 'Local'],
                ]}
                onChange={setScope}
              />
            )}
            <ProjectPicker value={pid} onChange={setPid} />
          </>
        }
      />
      {sc !== 'user' && <RestrictedNote projectId={pid} />}
      {file?.error && <p className="mb-3 rounded-md bg-bad-soft px-3 py-2 text-xs text-bad">{file.error}. Fix the file by hand; Atelier will not overwrite it.</p>}
      {file?.disableAllHooks && <p className="mb-3 rounded-md bg-hover px-3 py-2 text-xs text-muted">This file sets disableAllHooks: no hooks run while that is on.</p>}

      {!file && <Spinner />}
      {file && !file.error && (
        <>
          {hooks.length === 0 && !edit && <Empty>No command hooks in this settings file.</Empty>}
          {hooks.length > 0 && (
            <Card>
              {hooks.map((h, i) => (
                <div key={i} className={cx(rowCls, 'flex items-start gap-3')}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      {h.event}
                      {h.matcher && <span className="rounded bg-hover px-1.5 py-px font-mono text-2xs text-muted">{h.matcher}</span>}
                      {h.timeout && <span className="text-2xs text-faint">{h.timeout}s</span>}
                    </div>
                    <code className="mt-1 block truncate font-mono text-xs text-muted" title={h.command}>
                      {h.command}
                    </code>
                  </div>
                  <IconButton label="Edit hook" size="sm" onClick={() => setEdit({ index: i, hook: h })}>
                    <Pencil size={14} />
                  </IconButton>
                  <IconButton label="Remove hook" size="sm" className="hover:text-bad" onClick={() => setHooks(hooks.filter((_, j) => j !== i))}>
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              ))}
            </Card>
          )}
          {file.otherHooks > 0 && (
            <p className="mt-2 text-2xs text-faint">
              {file.otherHooks} hook{file.otherHooks === 1 ? '' : 's'} of other types (prompt, http, agent) {file.otherHooks === 1 ? 'is' : 'are'} kept as they are.
            </p>
          )}
          {edit && <HookEditor edit={edit} onCancel={() => setEdit(null)} onDone={commit} />}
          <div className="mt-4 flex items-center justify-between gap-2">
            <Button size="sm" onClick={() => setEdit({ index: null, hook: { event: 'PostToolUse', matcher: '', type: 'command', command: '', timeout: null } })} disabled={!!edit}>
              <Plus size={14} /> Add hook
            </Button>
            <div className="flex gap-2">
              <Button variant="ghost" disabled={!dirty} onClick={() => setHooks(file.hooks)}>
                Revert
              </Button>
              <Button variant="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>
                Save hooks
              </Button>
            </div>
          </div>
          <p className="mt-3 text-2xs leading-relaxed text-faint">
            Hooks run with your user rights and without asking. Atelier asks you to confirm every new command before it is saved, and project hooks only run once you trust the project.
          </p>
        </>
      )}

      {diag.length > 0 && (
        <div className="mt-6">
          <h4 className="mb-2 text-xs font-medium text-muted">Recent hook runs</h4>
          <Card>
            {diag.map((d) => (
              <div key={d.id} className={cx(rowCls, 'py-2 text-xs')}>
                <span className={cx(d.level === 'error' ? 'text-bad' : d.level === 'warn' ? 'text-warn' : 'text-muted')}>{d.text}</span>
                <span className="ml-2 text-2xs text-faint">{new Date(d.at).toLocaleTimeString()}</span>
                {d.detail && <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap font-mono text-2xs text-faint">{d.detail}</pre>}
              </div>
            ))}
          </Card>
        </div>
      )}
    </div>
  );
}

function HookEditor({ edit, onCancel, onDone }: { edit: Edit; onCancel: () => void; onDone: (e: Edit) => void }) {
  const [h, setH] = useState(edit.hook);
  const set = (p: Partial<HookEntry>) => setH({ ...h, ...p });
  return (
    <div className="enter mt-4 space-y-3 rounded-lg bg-raised p-4 shadow-[0_0_0_1px_var(--line-strong)]">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Event" hint={EVENT_HINT[h.event]}>
          <Dropdown label="Event" variant="field" value={h.event} options={HOOK_EVENT_NAMES.map((e) => ({ value: e, label: e }))} onChange={(v) => set({ event: v })} />
        </Field>
        <Field label="Matcher" hint={MATCHER_EVENTS.has(h.event) ? 'Tool name or regex, e.g. Bash or Edit|Write. Empty matches everything.' : 'Not used for this event.'}>
          <input className={cx(inputCls, 'font-mono text-xs')} value={h.matcher} disabled={!MATCHER_EVENTS.has(h.event)} onChange={(e) => set({ matcher: e.target.value })} />
        </Field>
      </div>
      <Field label="Command" hint="Runs in a shell (Git Bash or PowerShell on Windows, depending on your Claude Code setup). The event details arrive as JSON on stdin.">
        <input className={cx(inputCls, 'font-mono text-xs')} value={h.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx prettier --write ." autoFocus />
      </Field>
      <Field label="Timeout (seconds)" hint="Optional, 1–3600.">
        <input className={cx(inputCls, 'w-32')} inputMode="numeric" value={h.timeout ?? ''} onChange={(e) => set({ timeout: e.target.value ? Math.max(1, Math.min(3600, Number(e.target.value) || 0)) : null })} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" disabled={!h.command.trim()} onClick={() => onDone({ ...edit, hook: { ...h, matcher: MATCHER_EVENTS.has(h.event) ? h.matcher : '' } })}>
          {edit.index === null ? 'Add' : 'Apply'}
        </Button>
      </div>
    </div>
  );
}
