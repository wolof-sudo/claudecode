// Project trust: shows whether Claude Code may load this project's own
// configuration (hooks, MCP servers, permission rules, skills, agents, commands,
// plugins), what exactly that configuration contains, and lets the user trust
// (native confirmation in the main process) or revoke trust.
import { ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Project, TrustReview, TrustState } from '../../../shared/types';
import { api } from '../../api';
import { askConfirm, openSettings, refreshTrust, useStore } from '../../store';
import { Button, cx } from '../ui';
import { attempt } from './common';

export function trustLabel(t: TrustState | undefined): { text: string; tone: 'good' | 'warn' | 'muted' } {
  if (!t || t.status === 'none') return { text: 'No Claude Code config', tone: 'muted' };
  if (t.status === 'trusted') return { text: 'Trusted', tone: 'good' };
  if (t.status === 'changed') return { text: 'Changed since trusted', tone: 'warn' };
  if (t.status === 'incomplete') return { text: 'Cannot be checked', tone: 'warn' };
  return { text: 'Restricted', tone: 'warn' };
}

export function TrustPanel({ project }: { project: Project }) {
  const t = useStore((s) => s.trust[project.id]);
  const [review, setReview] = useState<TrustReview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setReview(null);
    void attempt(() => api.trust.review(project.id)).then((r) => r && setReview(r.review));
  }, [project.id, t?.hash, t?.status]);

  const grant = async () => {
    setBusy(true);
    await attempt(() => api.trust.grant(project.id), (ok) => (ok ? 'Project trusted' : null));
    await refreshTrust(project.id);
    setBusy(false);
  };
  const revoke = async () => {
    const ok = await askConfirm({
      title: `Stop trusting ${project.name}?`,
      body: 'From the next message on, Claude Code ignores this project’s hooks, MCP servers, permission rules, skills, agents, commands and CLAUDE.md. Chats keep working.',
      confirmLabel: 'Revoke trust',
      danger: true,
    });
    if (!ok) return;
    await attempt(() => api.trust.revoke(project.id), 'Trust revoked');
    await refreshTrust(project.id);
  };

  const label = trustLabel(t);
  const Icon = t?.status === 'trusted' ? ShieldCheck : t?.status === 'none' || !t ? ShieldOff : ShieldAlert;
  const r = review;
  const items: [string, string[]][] = r
    ? [
        ['Hooks (run automatically)', r.hooks.map((h) => `${h.event}${h.matcher ? ` [${h.matcher}]` : ''}: ${h.command}`)],
        ['MCP servers', r.mcpServers.map((m) => `${m.name} (${m.type}): ${m.target}${m.envKeys.length ? `  env: ${m.envKeys.join(', ')}` : ''}`)],
        ['Helper commands', r.helpers.map((h) => `${h.key}: ${h.command}`)],
        ['Permission rules: allow', r.permissions.allow],
        ['Permission rules: deny / ask', [...r.permissions.deny, ...r.permissions.ask]],
        ['Extra folders', r.permissions.additionalDirectories],
        ['Environment variables', r.envKeys],
        ['Plugins / marketplaces', [...r.plugins, ...r.marketplaces]],
        ['Skills', r.skills],
        ['Agents', r.agents],
        ['Commands', r.commands],
      ]
    : [];

  return (
    <div className="mt-6">
      <div className="flex items-center gap-2.5">
        <Icon size={16} className={cx(label.tone === 'good' ? 'text-good' : label.tone === 'warn' ? 'text-warn' : 'text-faint')} />
        <h4 className="text-sm font-medium">Trust: {label.text}</h4>
        <div className="ml-auto flex gap-2">
          {t && t.status !== 'none' && t.status !== 'trusted' && t.status !== 'incomplete' && (
            <Button size="sm" variant="primary" loading={busy} onClick={() => void grant()}>
              Review and trust…
            </Button>
          )}
          {t?.status === 'trusted' && (
            <Button size="sm" variant="danger" onClick={() => void revoke()}>
              Revoke trust
            </Button>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {t?.status === 'trusted'
          ? `Claude Code loads this project’s own configuration${t.trustedAt ? ` (trusted ${new Date(t.trustedAt).toLocaleString()})` : ''}. If any of these files change, Atelier asks again.`
          : t?.status === 'none' || !t
            ? 'This project has no .claude folder or .mcp.json, so there is nothing that could run on its own.'
            : t.status === 'incomplete'
              ? 'Atelier could not read all of this project’s Claude Code configuration (see the warning below), so it cannot be trusted. Chats run without it. Fix the listed files, then review again.'
              : 'Until you trust it, chats in this project run without its hooks, MCP servers, permission rules, skills, agents, commands and CLAUDE.md.'}
      </p>
      {r && t?.status !== 'none' && (
        <div className="mt-3 rounded-lg text-xs shadow-[0_0_0_1px_var(--line-strong)]">
          {r.warnings.length > 0 && (
            <ul className="space-y-1 border-b border-line bg-[color-mix(in_srgb,var(--warn)_9%,transparent)] px-4 py-3 text-warn">
              {r.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {items
            .filter(([, v]) => v.length)
            .map(([k, v]) => (
              <div key={k} className="border-b border-line px-4 py-2.5 last:border-0">
                <div className="mb-1 font-medium text-fg">{k}</div>
                <ul className="space-y-0.5 font-mono text-2xs text-muted">
                  {v.map((x, i) => (
                    <li key={i} className="break-all">
                      {x}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          <div className="px-4 py-2.5 text-2xs text-faint">
            {r.files.length} file{r.files.length === 1 ? '' : 's'} checked{r.truncated ? ' (list cut off, too many files)' : ''}. Values of environment variables are never shown.
          </div>
        </div>
      )}
    </div>
  );
}

/** Small header chip for project chats that are restricted (untrusted or changed). Opens Settings → Projects. */
export function TrustBadge({ projectId }: { projectId: string }) {
  const t = useStore((s) => s.trust[projectId]);
  if (!t || t.status === 'none' || t.status === 'trusted') return null;
  return (
    <button
      type="button"
      onClick={() => openSettings('projects')}
      data-tip="Claude Code ignores this project’s hooks, MCP servers, permission rules, skills, agents, commands and CLAUDE.md until you trust it"
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-xs text-warn transition-colors hover:bg-hover"
    >
      <ShieldAlert size={12} />
      {t.status === 'changed' ? 'Config changed' : t.status === 'incomplete' ? 'Config unchecked' : 'Restricted'}
    </button>
  );
}
