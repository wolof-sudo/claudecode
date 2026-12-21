import { FileDiff, Folder, Settings } from 'lucide-react';
import type { EffortChoice } from '../../shared/types';
import { api } from '../api';
import { openSettings, setState, useStore } from '../store';
import { IconButton, StatusDot, type MenuOption } from './ui';
import { TrustBadge } from './extensions/TrustPanel';

const EFFORT_LABEL: Record<string, string> = {
  default: 'Auto',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};
const EFFORT_HINT: Record<string, string> = {
  low: 'Fastest answers, least thinking',
  medium: 'Balanced',
  high: 'Thinks longer on hard problems',
  xhigh: 'Even more thinking, slower',
  max: 'Longest thinking, uses the most of your limits',
};

export function useModelControls() {
  const settings = useStore((s) => s.settings);
  const models = useStore((s) => s.models);
  const modelOptions: MenuOption<string>[] = [
    { value: '', label: 'Default model', hint: 'What Claude Code uses by default for your account' },
    ...models.filter((m) => m.value !== 'default').map((m) => ({ value: m.value, label: m.displayName, hint: m.description })),
  ];
  if (settings?.model && !modelOptions.some((o) => o.value === settings.model)) {
    modelOptions.push({ value: settings.model, label: settings.model, hint: 'Saved choice (not in the current list)' });
  }
  const current = models.find((m) => m.value === (settings?.model ?? 'default')) ?? models.find((m) => m.value === 'default');
  const levels = current?.supportsEffort ? current.effortLevels : [];
  const effortOptions: MenuOption<EffortChoice>[] = [
    { value: 'default', label: EFFORT_LABEL.default, hint: 'Let the model decide how long to think' },
    ...levels.map((l) => ({ value: l as EffortChoice, label: EFFORT_LABEL[l] ?? l, hint: EFFORT_HINT[l] })),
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
  const running = useStore((s) => (s.currentId ? !!s.running[s.currentId] : false));
  const hasChanges = useStore((s) => !!s.currentId && !!s.messages[s.currentId]?.some((m) => m.blocks.some((b) => b.type === 'tool' && (!!b.change || !!b.changes?.length))));
  const liveChanges = useStore((s) => !!s.currentId && !!s.live[s.currentId]?.blocks.some((b) => b.type === 'tool' && (!!b.change || !!b.changes?.length)));
  const project = projects.find((p) => p.id === (conv ? conv.projectId : draftProject));
  const win = window.atelier.platform === 'win32' || window.atelier.platform === 'linux';

  return (
    <header className="drag flex h-11 shrink-0 items-center gap-1 pl-4 pr-2" style={{ paddingRight: win ? 146 : 8 }}>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        {conv ? (
          <h1 className="min-w-0 truncate text-sm font-medium text-fg">{conv.title}</h1>
        ) : (
          <h1 className="text-sm text-muted">New chat</h1>
        )}
        {running && <StatusDot tone="accent" pulse />}
        {project && (
          <button
            type="button"
            onClick={() => void api.projects.reveal(project.id)}
            data-tip={project.path}
            className="inline-flex h-6 min-w-0 max-w-[200px] shrink items-center gap-1.5 rounded-sm px-1.5 text-xs text-muted transition-colors hover:bg-hover hover:text-fg"
          >
            <Folder size={12} className="shrink-0" />
            <span className="truncate">{project.name}</span>
          </button>
        )}
        {project && <TrustBadge projectId={project.id} />}
      </div>
      {currentId && auth && !auth.loggedIn && (
        <button
          type="button"
          onClick={() => openSettings('account')}
          className="inline-flex h-7 items-center gap-2 rounded-md px-2.5 text-xs font-medium text-bad transition-colors hover:bg-bad-soft"
        >
          <StatusDot tone="bad" />
          Not connected
        </button>
      )}
      {currentId && (hasChanges || liveChanges) && (
        <IconButton label={changesOpen ? 'Hide changes' : 'Show changed files'} active={changesOpen} onClick={() => setState({ changesOpen: !changesOpen })}>
          <FileDiff size={16} />
        </IconButton>
      )}
      <IconButton label="Settings (Ctrl+,)" onClick={() => openSettings()}>
        <Settings size={16} />
      </IconButton>
    </header>
  );
}
