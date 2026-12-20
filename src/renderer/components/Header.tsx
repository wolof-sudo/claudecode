import { Brain, FileDiff, Folder, Settings, Sparkles } from 'lucide-react';
import type { EffortChoice } from '../../shared/types';
import { openSettings, setState, updateSettings, useStore } from '../store';
import { Dropdown, IconButton, cx, type MenuOption } from './ui';

const EFFORT_LABEL: Record<string, string> = {
  default: 'Default effort',
  low: 'Low effort',
  medium: 'Medium effort',
  high: 'High effort',
  xhigh: 'Extra-high effort',
  max: 'Max effort',
};

export function useModelControls() {
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.models);
  const modelOptions: MenuOption<string>[] = [
    { value: '', label: 'Default model', hint: 'Whatever Claude Code uses by default for your account' },
    ...models.filter((m) => m.value !== 'default').map((m) => ({ value: m.value, label: m.displayName, hint: m.description })),
  ];
  if (settings?.model && !modelOptions.some((o) => o.value === settings.model)) {
    modelOptions.push({ value: settings.model, label: settings.model, hint: 'Saved choice (not in the current list)' });
  }
  const current = models.find((m) => m.value === (settings?.model ?? 'default')) ?? models.find((m) => m.value === 'default');
  const levels = current?.supportsEffort ? current.effortLevels : [];
  const effortOptions: MenuOption<EffortChoice>[] = [
    { value: 'default', label: EFFORT_LABEL.default, hint: 'Let the model decide' },
    ...levels.map((l) => ({ value: l as EffortChoice, label: EFFORT_LABEL[l] ?? l })),
  ];
  return { settings, modelOptions, effortOptions, effortSupported: levels.length > 0 };
}

export function Header() {
  const currentId = useStore((s) => s.currentId);
  const conv = useStore((s) => s.conversations.find((c) => c.id === s.currentId));
  const draftProject = useStore((s) => s.draftProjectId);
  const projects = useStore((s) => s.projects);
  const auth = useStore((s) => s.auth);
  const changesOpen = useStore((s) => s.changesOpen);
  const messages = useStore((s) => (s.currentId ? s.messages[s.currentId] : undefined));
  const { settings, modelOptions, effortOptions, effortSupported } = useModelControls();
  const project = projects.find((p) => p.id === (conv ? conv.projectId : draftProject));
  const hasChanges = !!messages?.some((m) => m.blocks.some((b) => b.type === 'tool' && b.change));
  const win = window.atelier.platform === 'win32' || window.atelier.platform === 'linux';

  return (
    <header className="drag flex h-11 shrink-0 items-center gap-1 px-3" style={{ paddingRight: win ? 148 : 12 }}>
      <div className="flex min-w-0 items-center gap-2">
        {conv ? <h1 className="truncate text-[14px] font-medium">{conv.title}</h1> : <h1 className="text-[14px] text-muted">New chat</h1>}
        {project && (
          <span className="no-drag inline-flex max-w-[180px] items-center gap-1 rounded-md bg-hover px-1.5 py-0.5 text-[12px] text-muted" title={project.path}>
            <Folder size={12} />
            <span className="truncate">{project.name}</span>
          </span>
        )}
      </div>
      <div className="flex-1" />
      {settings && auth?.loggedIn && (
        <>
          <Dropdown
            label="Model"
            align="right"
            icon={<Sparkles size={14} />}
            value={settings.model ?? ''}
            options={modelOptions}
            onChange={(v) => updateSettings({ model: v || null })}
          />
          {effortSupported && (
            <Dropdown
              label="Thinking effort"
              align="right"
              icon={<Brain size={14} />}
              value={settings.effort}
              options={effortOptions}
              onChange={(v) => updateSettings({ effort: v })}
            />
          )}
        </>
      )}
      {currentId && hasChanges && (
        <IconButton label={changesOpen ? 'Hide changes' : 'Show changed files'} className={cx(changesOpen && 'bg-hover text-fg')} onClick={() => setState({ changesOpen: !changesOpen })}>
          <FileDiff size={17} />
        </IconButton>
      )}
      <button
        type="button"
        onClick={() => openSettings('account')}
        title={auth?.loggedIn ? 'Account connected' : 'Account not connected'}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] text-muted hover:bg-hover hover:text-fg"
      >
        <span className={cx('h-2 w-2 rounded-full', auth == null ? 'bg-faint' : auth.loggedIn ? 'bg-good' : 'bg-bad')} />
        {!auth?.loggedIn && <span>Not connected</span>}
      </button>
      <IconButton label="Settings (Ctrl+,)" onClick={() => openSettings()}>
        <Settings size={17} />
      </IconButton>
    </header>
  );
}
