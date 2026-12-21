// Skills, subagents, slash commands and hooks are plain files that Claude Code
// itself loads (SKILL.md folders, agent/command Markdown files, the `hooks`
// block of settings.json). Atelier edits those files directly — the same files
// the CLI reads — so nothing is simulated: whatever is saved here is what the
// next Claude Code session loads.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { ExtScope, ExtensionLists, HookEntry, HooksFile, SettingsScopeChoice, SkillDoc } from '../shared/types.js';
import {
  assertNotLink,
  assertSafeName,
  frontMatterLines,
  parseFrontMatter,
  readJson,
  safeJoin,
  scopeDir,
  serializeFrontMatter,
  settingsFile,
  updateJson,
  userConfigDir,
  writeFileAtomic,
} from './claudeConfig.js';

const MAX_DOC = 400_000;

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function readDoc(file: string): string {
  const buf = readFileSync(file);
  if (buf.length > MAX_DOC) throw new Error(`${path.basename(file)} is larger than 400 kB`);
  return buf.toString('utf8');
}

// ------------------------------------------------------------------ list

export function listExtensions(projectPath: string | null, env: NodeJS.ProcessEnv = process.env): ExtensionLists {
  const out: ExtensionLists = { skills: [], agents: [], commands: [], errors: [] };
  const scopes: ExtScope[] = projectPath ? ['user', 'project'] : ['user'];
  for (const scope of scopes) {
    const base = scopeDir(scope, projectPath, env);
    for (const name of listDir(path.join(base, 'skills'))) {
      const dir = path.join(base, 'skills', name);
      const file = path.join(dir, 'SKILL.md');
      if (!existsSync(file)) continue;
      try {
        out.skills.push(skillFromFile(name, scope, file));
      } catch (e) {
        out.errors.push(`${file}: ${(e as Error).message}`);
      }
    }
    for (const f of listDir(path.join(base, 'agents'))) {
      if (!f.endsWith('.md')) continue;
      const file = path.join(base, 'agents', f);
      try {
        const fm = parseFrontMatter(readDoc(file));
        out.agents.push({
          name: fm.data.name || f.replace(/\.md$/, ''),
          scope,
          description: fm.data.description ?? '',
          tools: fm.data.tools ?? '',
          model: fm.data.model ?? '',
          body: fm.body,
          path: file,
        });
      } catch (e) {
        out.errors.push(`${file}: ${(e as Error).message}`);
      }
    }
    for (const f of listDir(path.join(base, 'commands'))) {
      if (!f.endsWith('.md')) continue;
      const file = path.join(base, 'commands', f);
      try {
        const fm = parseFrontMatter(readDoc(file));
        out.commands.push({
          name: f.replace(/\.md$/, ''),
          scope,
          description: fm.data.description ?? '',
          argumentHint: fm.data['argument-hint'] ?? '',
          allowedTools: fm.data['allowed-tools'] ?? '',
          model: fm.data.model ?? '',
          body: fm.body,
          path: file,
        });
      } catch (e) {
        out.errors.push(`${file}: ${(e as Error).message}`);
      }
    }
  }
  return out;
}

function skillFromFile(dirName: string, scope: ExtScope, file: string): SkillDoc {
  const fm = parseFrontMatter(readDoc(file));
  const dir = path.dirname(file);
  const files: string[] = [];
  const walk = (d: string, rel: string, depth: number) => {
    for (const e of listDir(d)) {
      if (files.length > 200 || depth > 4) return;
      const abs = path.join(d, e);
      const r = rel ? `${rel}/${e}` : e;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs, r, depth + 1);
      else if (r !== 'SKILL.md') files.push(st.isSymbolicLink() ? `${r} (link)` : r);
    }
  };
  walk(dir, '', 0);
  return {
    name: fm.data.name || dirName,
    scope,
    description: fm.data.description ?? '',
    allowedTools: fm.data['allowed-tools'] ?? '',
    model: fm.data.model ?? '',
    body: fm.body,
    path: file,
    files,
  };
}

// ------------------------------------------------------------------ save

/**
 * Path of an extension file, checked against the scope's anchor: the project
 * folder for project scope (so a `.claude` or `.claude/skills` that is a link
 * to somewhere else is refused) and the user's config dir for user scope.
 */
function extPath(scope: ExtScope, projectPath: string | null, env: NodeJS.ProcessEnv, ...parts: string[]): string {
  if (scope === 'user') return safeJoin(userConfigDir(env), path.join(...parts));
  if (!projectPath) throw new Error('A project is required for project scope');
  return safeJoin(projectPath, path.join('.claude', ...parts));
}

function existingExtra(file: string): string[] {
  try {
    // all existing lines; serializeFrontMatter drops the keys that are being edited
    return existsSync(file) ? frontMatterLines(readDoc(file)) : [];
  } catch {
    return [];
  }
}

function checkCommon(description: string, body: string) {
  if (!description.trim()) throw new Error('A description is required: Claude uses it to decide when to use this.');
  if (description.length > 1024) throw new Error('The description is limited to 1024 characters.');
  if (body.length > MAX_DOC) throw new Error('The text is too long.');
}

export interface SaveSkill {
  scope: ExtScope;
  name: string;
  description: string;
  allowedTools: string;
  model: string;
  body: string;
  /** previous name when renaming */
  replaces?: string;
}

export function saveSkill(projectPath: string | null, s: SaveSkill, env: NodeJS.ProcessEnv = process.env): string {
  assertSafeName(s.name, 'Skill name');
  checkCommon(s.description, s.body);
  const root = path.join(scopeDir(s.scope, projectPath, env), 'skills');
  const dir = extPath(s.scope, projectPath, env, 'skills', s.name);
  if (s.replaces && s.replaces !== s.name) {
    assertSafeName(s.replaces);
    if (existsSync(dir)) throw new Error(`A skill named "${s.name}" already exists.`);
    const old = extPath(s.scope, projectPath, env, 'skills', s.replaces);
    if (!existsSync(path.join(old, 'SKILL.md'))) throw new Error('The skill to rename was not found.');
    mkdirSync(root, { recursive: true });
    // move the whole folder (scripts and references come along)
    renameDir(old, dir);
  }
  const file = path.join(dir, 'SKILL.md');
  const content = serializeFrontMatter(
    { name: s.name, description: s.description.trim(), 'allowed-tools': s.allowedTools.trim() || undefined, model: s.model.trim() || undefined },
    s.body,
    existingExtra(file),
  );
  writeFileAtomic(file, content);
  return file;
}

function renameDir(from: string, to: string) {
  assertNotLink(from);
  renameSync(from, to);
}

export interface SaveAgent {
  scope: ExtScope;
  name: string;
  description: string;
  tools: string;
  model: string;
  body: string;
  replaces?: string;
}

export function saveAgent(projectPath: string | null, a: SaveAgent, env: NodeJS.ProcessEnv = process.env): string {
  assertSafeName(a.name, 'Agent name');
  checkCommon(a.description, a.body);
  if (!a.body.trim()) throw new Error('The agent needs a system prompt.');
  const file = extPath(a.scope, projectPath, env, 'agents', `${a.name}.md`);
  const extra = existingExtra(a.replaces ? extPath(a.scope, projectPath, env, 'agents', `${assertSafeName(a.replaces)}.md`) : file);
  if (a.replaces && a.replaces !== a.name && existsSync(file)) throw new Error(`An agent named "${a.name}" already exists.`);
  writeFileAtomic(
    file,
    serializeFrontMatter({ name: a.name, description: a.description.trim(), tools: a.tools.trim() || undefined, model: a.model.trim() || undefined }, a.body, extra),
  );
  if (a.replaces && a.replaces !== a.name) removeFile(extPath(a.scope, projectPath, env, 'agents', `${a.replaces}.md`));
  return file;
}

export interface SaveCommand {
  scope: ExtScope;
  name: string;
  description: string;
  argumentHint: string;
  allowedTools: string;
  model: string;
  body: string;
  replaces?: string;
}

export function saveCommand(projectPath: string | null, c: SaveCommand, env: NodeJS.ProcessEnv = process.env): string {
  assertSafeName(c.name, 'Command name');
  checkCommon(c.description, c.body);
  if (!c.body.trim()) throw new Error('The command needs a prompt.');
  const file = extPath(c.scope, projectPath, env, 'commands', `${c.name}.md`);
  const extra = existingExtra(c.replaces ? extPath(c.scope, projectPath, env, 'commands', `${assertSafeName(c.replaces)}.md`) : file);
  if (c.replaces && c.replaces !== c.name && existsSync(file)) throw new Error(`A command named "${c.name}" already exists.`);
  writeFileAtomic(
    file,
    serializeFrontMatter(
      {
        description: c.description.trim(),
        'argument-hint': c.argumentHint.trim() || undefined,
        'allowed-tools': c.allowedTools.trim() || undefined,
        model: c.model.trim() || undefined,
      },
      c.body,
      extra,
    ),
  );
  if (c.replaces && c.replaces !== c.name) removeFile(extPath(c.scope, projectPath, env, 'commands', `${c.replaces}.md`));
  return file;
}

function removeFile(f: string) {
  if (existsSync(f)) {
    assertNotLink(f);
    rmSync(f);
  }
}

export function deleteExtension(projectPath: string | null, kind: 'skill' | 'agent' | 'command', scope: ExtScope, name: string, env: NodeJS.ProcessEnv = process.env) {
  assertSafeName(name);
  if (kind === 'skill') {
    const dir = extPath(scope, projectPath, env, 'skills', name);
    if (!existsSync(path.join(dir, 'SKILL.md'))) throw new Error('Skill not found');
    if (lstatSync(dir).isSymbolicLink()) rmSync(dir); // remove the link, not its target
    else rmSync(dir, { recursive: true, force: false });
    return;
  }
  removeFile(extPath(scope, projectPath, env, kind === 'agent' ? 'agents' : 'commands', `${name}.md`));
}

// ----------------------------------------------------------------- hooks
// Atelier edits `command` hooks (the common case) and leaves every other hook
// type and unknown key exactly as it was.

interface RawHook {
  type?: string;
  command?: string;
  timeout?: number;
  [k: string]: unknown;
}
interface RawGroup {
  matcher?: string;
  hooks?: RawHook[];
  [k: string]: unknown;
}

export function readHooks(scope: SettingsScopeChoice, projectPath: string | null, env: NodeJS.ProcessEnv = process.env): HooksFile {
  const file = settingsFile(scope, projectPath, env);
  const out: HooksFile = { scope, path: file, hooks: [], otherHooks: 0, disableAllHooks: false };
  let s: Record<string, unknown> | null;
  try {
    s = readJson(file);
  } catch (e) {
    out.error = `Not valid JSON: ${(e as Error).message}`;
    return out;
  }
  out.disableAllHooks = s?.disableAllHooks === true;
  const hooks = (s?.hooks ?? {}) as Record<string, RawGroup[]>;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        if ((h.type ?? 'command') === 'command' && typeof h.command === 'string') {
          out.hooks.push({ event, matcher: typeof g.matcher === 'string' ? g.matcher : '', type: 'command', command: h.command, timeout: typeof h.timeout === 'number' ? h.timeout : null });
        } else out.otherHooks++;
      }
    }
  }
  return out;
}

export function validateHook(h: HookEntry) {
  if (!/^[A-Za-z]+$/.test(h.event)) throw new Error('Invalid hook event');
  if (!h.command.trim()) throw new Error('A hook needs a command.');
  if (h.command.length > 8000) throw new Error('The command is too long.');
  if (h.matcher.length > 500) throw new Error('The matcher is too long.');
  if (h.timeout != null && (!Number.isFinite(h.timeout) || h.timeout < 1 || h.timeout > 3600)) throw new Error('Timeout must be between 1 and 3600 seconds.');
}

/** Replaces the command hooks of a settings file; non-command hooks are kept. */
export function writeHooks(scope: SettingsScopeChoice, projectPath: string | null, list: HookEntry[], env: NodeJS.ProcessEnv = process.env) {
  list.forEach(validateHook);
  const file = settingsFile(scope, projectPath, env);
  // a project's .claude folder must not lead outside the project
  if (scope !== 'user') safeJoin(projectPath!, path.relative(projectPath!, file));
  updateJson(file, (cur) => {
    const old = (cur.hooks ?? {}) as Record<string, RawGroup[]>;
    const next: Record<string, RawGroup[]> = {};
    // keep non-command hooks where they were
    for (const [event, groups] of Object.entries(old)) {
      if (!Array.isArray(groups)) continue;
      for (const g of groups) {
        const others = (Array.isArray(g?.hooks) ? g.hooks : []).filter((h) => !((h.type ?? 'command') === 'command' && typeof h.command === 'string'));
        if (others.length) (next[event] ??= []).push({ ...g, hooks: others });
      }
    }
    for (const h of list) {
      const groups = (next[h.event] ??= []);
      let g = groups.find((x) => (x.matcher ?? '') === h.matcher && x.hooks?.every((y) => (y.type ?? 'command') === 'command'));
      if (!g) {
        g = h.matcher ? { matcher: h.matcher, hooks: [] } : { hooks: [] };
        groups.push(g);
      }
      g.hooks!.push(h.timeout ? { type: 'command', command: h.command, timeout: h.timeout } : { type: 'command', command: h.command });
    }
    const res = { ...cur };
    if (Object.keys(next).length) res.hooks = next;
    else delete res.hooks;
    return res;
  });
}
