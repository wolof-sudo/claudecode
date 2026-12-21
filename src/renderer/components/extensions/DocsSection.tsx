// Skills, subagents and slash commands: Markdown files with front matter that
// Claude Code discovers in ~/.claude/<kind>/ (global) and <project>/.claude/<kind>/.
// Atelier edits those files directly (main process validates names and paths);
// what Claude Code actually loaded, including plugin-provided entries, comes
// from a live Claude Code session (loadInspect).
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentDoc, CommandDoc, ExtScope, ExtensionLists, SkillDoc } from '../../../shared/types';
import { api } from '../../api';
import { askConfirm, configChanged, loadInspect, useStore } from '../../store';
import { Button, Dropdown, IconButton, cx } from '../ui';
import { Card, Empty, Field, ProjectPicker, RestrictedNote, ScopeBadge, SectionHeader, Spinner, areaCls, attempt, inputCls, rowCls, useScopeProject } from './common';

export type DocKind = 'skill' | 'agent' | 'command';

interface Draft {
  kind: DocKind;
  scope: ExtScope;
  name: string;
  description: string;
  /** skills/commands: allowed-tools; agents: tools */
  tools: string;
  argumentHint: string;
  model: string;
  body: string;
  replaces?: string;
}

type AnyDoc = SkillDoc | AgentDoc | CommandDoc;

const COPY: Record<DocKind, { one: string; many: string; empty: string; body: string; bodyHint: string; toolsLabel: string; toolsHint: string; placeholder: string }> = {
  skill: {
    one: 'skill',
    many: 'skills',
    empty: 'No skills yet. A skill is a folder with a SKILL.md that Claude loads when its description matches the task.',
    body: 'Instructions',
    bodyHint: 'Markdown. Claude reads this when it decides to use the skill. Extra files (scripts, references) can live next to SKILL.md in the skill folder.',
    toolsLabel: 'Allowed tools',
    toolsHint: 'Optional. Tools Claude may use without asking while this skill is active, e.g. Read, Grep, Bash(npm test:*).',
    placeholder: '# How to …\n\n1. …',
  },
  agent: {
    one: 'agent',
    many: 'agents',
    empty: 'No custom subagents yet. A subagent has its own system prompt, tools and model; Claude delegates matching tasks to it.',
    body: 'System prompt',
    bodyHint: 'Markdown. This replaces the system prompt while the subagent works.',
    toolsLabel: 'Tools',
    toolsHint: 'Optional. Comma-separated, e.g. Read, Grep, Glob. Leave empty to inherit all tools of the main chat.',
    placeholder: 'You are a careful code reviewer. …',
  },
  command: {
    one: 'command',
    many: 'commands',
    empty: 'No custom slash commands yet. A command is a prompt you start with /name in a chat.',
    body: 'Prompt',
    bodyHint: 'Markdown. $ARGUMENTS is replaced by what you type after the command; $1, $2 … by single arguments. Lines starting with !` run shell commands (only with permission).',
    toolsLabel: 'Allowed tools',
    toolsHint: 'Optional. Tools the command may use without asking, e.g. Bash(git status:*).',
    placeholder: 'Review the changes in $ARGUMENTS and …',
  },
};

const MODEL_OPTIONS = [
  { value: '', label: 'Inherit', hint: 'Use the chat’s model' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'opus', label: 'Opus' },
  { value: 'haiku', label: 'Haiku' },
];

function toDraft(kind: DocKind, d: AnyDoc): Draft {
  return {
    kind,
    scope: d.scope,
    name: d.name,
    description: d.description,
    tools: 'tools' in d ? d.tools : 'allowedTools' in d ? d.allowedTools : '',
    argumentHint: 'argumentHint' in d ? d.argumentHint : '',
    model: d.model,
    body: d.body,
    replaces: d.name,
  };
}

function listOf(kind: DocKind, l: ExtensionLists): AnyDoc[] {
  return kind === 'skill' ? l.skills : kind === 'agent' ? l.agents : l.commands;
}

export function DocsSection({ kind }: { kind: DocKind }) {
  const [pid, setPid] = useScopeProject();
  const version = useStore((s) => s.configVersion);
  const live = useStore((s) => s.inspect[pid ?? '']);
  const [lists, setLists] = useState<ExtensionLists | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const c = COPY[kind];

  const load = async () => {
    const l = await attempt(() => api.ext.list(pid));
    if (l) setLists(l);
  };
  useEffect(() => {
    setDraft(null);
    setLists(null);
    void load();
    if (kind !== 'skill') void loadInspect(pid);
  }, [pid, kind, version]);

  const docs = lists ? listOf(kind, lists) : [];
  const own = new Set(docs.map((d) => d.name));
  // what Claude Code loaded beyond the files Atelier manages (plugins, built-ins)
  const extra =
    kind === 'agent'
      ? (live?.agents ?? []).filter((a) => !own.has(a.name)).map((a) => ({ name: a.name, description: a.description }))
      : kind === 'command'
        ? (live?.commands ?? []).filter((x) => !x.builtin && !own.has(x.name)).map((x) => ({ name: x.name, description: x.description }))
        : [];

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    const base = { projectId: draft.scope === 'project' ? pid : null, scope: draft.scope, name: draft.name.trim(), description: draft.description, model: draft.model, body: draft.body };
    const replaces = draft.replaces && draft.replaces !== base.name ? draft.replaces : undefined;
    const r = await attempt(
      () =>
        kind === 'skill'
          ? api.ext.saveSkill({ ...base, allowedTools: draft.tools, replaces })
          : kind === 'agent'
            ? api.ext.saveAgent({ ...base, tools: draft.tools, replaces })
            : api.ext.saveCommand({ ...base, argumentHint: draft.argumentHint, allowedTools: draft.tools, replaces }),
      `Saved ${c.one} “${base.name}”`,
    );
    setSaving(false);
    if (r !== undefined) {
      setDraft(null);
      configChanged();
      await load();
    }
  };

  const remove = async (d: AnyDoc) => {
    const ok = await askConfirm({
      title: `Delete the ${c.one} “${d.name}”?`,
      body: kind === 'skill' ? 'The whole skill folder is deleted, including scripts and references inside it.' : `The file ${d.path} is deleted.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    await attempt(() => api.ext.remove({ projectId: d.scope === 'project' ? pid : null, kind, scope: d.scope, name: d.name }), `Deleted “${d.name}”`);
    configChanged();
    await load();
  };

  const blank = (): Draft => ({ kind, scope: pid ? 'project' : 'user', name: '', description: '', tools: '', argumentHint: '', model: '', body: '' });

  return (
    <div>
      <SectionHeader
        right={
          <>
            <ProjectPicker value={pid} onChange={setPid} />
            <IconButton label="Reload" size="sm" onClick={() => (configChanged(), void load())}>
              <RefreshCw size={14} />
            </IconButton>
            <Button size="sm" variant="primary" onClick={() => setDraft(blank())} disabled={!!draft}>
              <Plus size={14} /> New {c.one}
            </Button>
          </>
        }
      />
      <RestrictedNote projectId={pid} />
      {lists?.errors.length ? <p className="mb-3 text-xs text-bad">{lists.errors.join(' · ')}</p> : null}

      {draft && <Editor draft={draft} setDraft={setDraft} hasProject={!!pid} saving={saving} onSave={save} />}

      {!lists && <Spinner />}
      {lists && docs.length === 0 && !draft && <Empty mascot="curious">{c.empty}</Empty>}
      {docs.length > 0 && (
        <Card>
          {docs.map((d) => (
            <div key={`${d.scope}-${d.name}`} className={cx(rowCls, 'group flex items-start gap-3')}>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span className="truncate font-mono">{kind === 'command' ? `/${d.name}` : d.name}</span>
                  <ScopeBadge scope={d.scope} />
                  {d.model && <span className="text-2xs text-faint">{d.model}</span>}
                </div>
                <div className="mt-0.5 line-clamp-2 text-xs text-muted">{d.description || <i>No description</i>}</div>
                {'files' in d && d.files.length > 0 && <div className="mt-1 truncate text-2xs text-faint">Also contains: {d.files.join(', ')}</div>}
              </div>
              <IconButton label={`Edit ${d.name}`} size="sm" onClick={() => setDraft(toDraft(kind, d))}>
                <Pencil size={14} />
              </IconButton>
              <IconButton label={`Delete ${d.name}`} size="sm" className="hover:text-bad" onClick={() => void remove(d)}>
                <Trash2 size={14} />
              </IconButton>
            </div>
          ))}
        </Card>
      )}

      {extra.length > 0 && (
        <div className="mt-6">
          <h4 className="mb-2 text-xs font-medium text-muted">Also loaded by Claude Code (plugins and other sources, read-only here)</h4>
          <Card>
            {extra.map((x) => (
              <div key={x.name} className={cx(rowCls, 'py-2.5')}>
                <div className="font-mono text-sm">{kind === 'command' ? `/${x.name}` : x.name}</div>
                {x.description && <div className="mt-0.5 line-clamp-2 text-xs text-muted">{x.description}</div>}
              </div>
            ))}
          </Card>
        </div>
      )}
      {kind === 'skill' && (
        <p className="mt-4 text-2xs leading-relaxed text-faint">
          Skills from installed plugins are managed under Plugins. Claude Code decides on its own when a skill fits; you can also ask for one by name in a chat.
        </p>
      )}
    </div>
  );
}

function Editor({ draft, setDraft, hasProject, saving, onSave }: { draft: Draft; setDraft: (d: Draft | null) => void; hasProject: boolean; saving: boolean; onSave: () => void }) {
  const c = COPY[draft.kind];
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const isNew = !draft.replaces;
  return (
    <div className="enter mb-5 space-y-3 rounded-lg bg-raised p-4 shadow-[0_0_0_1px_var(--line-strong)]">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold">{isNew ? `New ${c.one}` : `Edit ${draft.replaces}`}</span>
        {isNew && (
          <Dropdown
            label="Where"
            variant="field"
            align="right"
            value={draft.scope}
            options={[
              { value: 'user', label: 'Global', hint: 'Available in every project' },
              ...(hasProject ? [{ value: 'project' as const, label: 'This project', hint: 'Stored in the project’s .claude folder (shared through the repository)' }] : []),
            ]}
            onChange={(v) => set({ scope: v })}
          />
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" hint="Letters, digits, - _ . (no spaces)">
          <input className={cx(inputCls, 'font-mono')} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={draft.kind === 'command' ? 'review' : 'code-reviewer'} autoFocus />
        </Field>
        <Field label="Model">
          <Dropdown label="Model" variant="field" value={MODEL_OPTIONS.some((o) => o.value === draft.model) ? draft.model : ''} options={MODEL_OPTIONS} onChange={(v) => set({ model: v })} />
        </Field>
      </div>
      <Field label="Description" hint={draft.kind === 'command' ? 'Shown in the / menu.' : 'Claude uses this to decide when to use it, so say when it applies.'}>
        <input className={inputCls} value={draft.description} onChange={(e) => set({ description: e.target.value })} maxLength={1024} />
      </Field>
      <div className={cx('grid gap-3', draft.kind === 'command' ? 'grid-cols-2' : 'grid-cols-1')}>
        <Field label={c.toolsLabel} hint={c.toolsHint}>
          <input className={cx(inputCls, 'font-mono text-xs')} value={draft.tools} onChange={(e) => set({ tools: e.target.value })} />
        </Field>
        {draft.kind === 'command' && (
          <Field label="Argument hint" hint="Shown after the command, e.g. [file] [focus]">
            <input className={cx(inputCls, 'font-mono text-xs')} value={draft.argumentHint} onChange={(e) => set({ argumentHint: e.target.value })} />
          </Field>
        )}
      </div>
      <Field label={c.body} hint={c.bodyHint}>
        <textarea className={areaCls} rows={10} value={draft.body} onChange={(e) => set({ body: e.target.value })} placeholder={c.placeholder} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setDraft(null)}>
          Cancel
        </Button>
        <Button variant="primary" loading={saving} disabled={!draft.name.trim() || !draft.description.trim()} onClick={onSave}>
          Save
        </Button>
      </div>
    </div>
  );
}
