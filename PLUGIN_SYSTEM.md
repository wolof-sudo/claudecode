# Plugins, skills, agents, commands and hooks in Atelier

Atelier does not have its own plugin format. It manages **Claude Code's** extensions, using Claude Code's own commands and files, so anything you set up in Atelier also works in the `claude` CLI and the other way round.

Everything lives in **Settings → Claude Code**.

## Where things are stored

| What | Global (all projects) | Project (shared through the repo) | Local (only you, this project) |
|---|---|---|---|
| Plugins (enabled list) | `~/.claude/settings.json` | `<project>/.claude/settings.json` | `<project>/.claude/settings.local.json` |
| Plugin files | `~/.claude/plugins/` (managed by Claude Code) | – | – |
| Skills | `~/.claude/skills/<name>/SKILL.md` | `<project>/.claude/skills/<name>/SKILL.md` | – |
| Agents | `~/.claude/agents/<name>.md` | `<project>/.claude/agents/<name>.md` | – |
| Slash commands | `~/.claude/commands/<name>.md` | `<project>/.claude/commands/<name>.md` | – |
| Hooks | `~/.claude/settings.json` | `<project>/.claude/settings.json` | `<project>/.claude/settings.local.json` |

On Windows `~` is `%USERPROFILE%`. If `CLAUDE_CONFIG_DIR` is set, it replaces `~/.claude`.

The **"Show for"** picker at the top of each section chooses between "Global only" and a project (global plus that project).

## Plugins

**Installed** lists your plugins with an on/off switch, details, update and uninstall. Plugins built into Claude Code are listed separately.

**Discover** lists plugins from Claude Code's official directory and from marketplaces you added. Pick a scope (you / this project / only me in this project) and press Install.

**Marketplaces** adds a marketplace: `owner/repo` on GitHub, an `https://` URL, a `git@` URL or a local folder.

What happens when you install:

1. Atelier shows a native confirmation with the plugin id and scope.
2. It runs `claude plugin install <id> --json -s <scope>` (never with `-y`).
3. If the marketplace declares an install command, Claude Code stops and reports it with a SHA-256. Atelier shows the exact command in a second dialog. Only if you confirm does it re-run with `--accept-command <sha256>`.
4. The result is shown as a message and logged in Diagnostics. Claude Code loads the plugin from the next message on.

Plugin commands appear as `/plugin:command` in the `/` menu; plugin agents as `plugin:agent` under Agents.

Plugins enabled in a project's settings only load once you trust that project (see SECURITY.md).

### Plugins that need an access key

Some plugins refer to an environment variable in their MCP server configuration. The official GitHub plugin needs `GITHUB_PERSONAL_ACCESS_TOKEN` and has no browser sign-in. Atelier shows such a plugin as "Not working yet" with a field for the key. The value is stored encrypted (Electron safeStorage) and added to the environment of the Claude Code processes Atelier starts. Shell commands Claude runs inherit that environment and can read it, so use a key with only the rights you need. Names that change which programs run or which account is used (`PATH`, `NODE_*`, `ANTHROPIC_*`, `CLAUDE_*` …) are refused.

When a plugin's server is not available for an answer, the chat says so once per server. The first request of each message waits up to 10 seconds for servers that are still starting (Claude Code's own limit is 2 seconds).

Not available yet: setting a plugin's own options (`hasUserConfig`); Claude Code only offers that interactively.

## Skills

A skill is a folder with a `SKILL.md`. Claude reads the description and loads the skill on its own when the task fits. The editor sets name, description, allowed tools, model and the instructions. Other files in the folder (scripts, references) are listed and kept; renaming a skill moves the whole folder. Front-matter keys Atelier does not edit are kept as they are.

## Agents (subagents)

An agent has its own system prompt, tool list and model. Claude hands matching tasks to it. The editor sets name, description, tools, model and prompt. Other keys such as `color`, `permissionMode`, `hooks` or `mcpServers` are kept untouched.

## Slash commands

A command is a prompt you start with `/name`. `$ARGUMENTS` is replaced by what you type after it, `$1`, `$2` … by single words. Lines starting with `` !` `` run a shell command first (with permission). The `/` menu in the message box shows everything Claude Code really offers for the current chat: built-in commands, your commands, plugin commands and skills.

## Hooks

Hooks are commands Claude Code runs on events (before/after a tool, when you send a message, when a session starts, …). Pick the settings file (Global / Project / Local), add hooks, then **Save hooks**. New commands need a native confirmation. Hooks of other types (prompt, http, agent) are kept but not editable here. Hook runs show up under "Recent hook runs" and in Diagnostics.

Project hooks only run in a trusted project.

## Diagnostics

Settings → Diagnostics shows what Claude Code reported during this app session: hook runs, MCP connection failures, plugin errors, Claude Code warnings and trust decisions. In memory only; key-like strings are masked.

## For developers

| Module | Role |
|---|---|
| `src/main/plugins.ts` | `claude plugin …` wrapper, id/source validation, JSON parsing |
| `src/main/extensions.ts` | skills/agents/commands files, hooks in settings files |
| `src/main/claudeConfig.ts` | config paths, safe joins (links, `..`, Windows names), atomic JSON, front matter |
| `src/main/trust.ts` | project fingerprint, trust store, review |
| `src/main/agent.ts` | `inspect()` asks a real Claude Code session what it loaded |
| `src/renderer/components/extensions/*` | the Settings sections |

Tests: `npm run test:unit`, `npm run test:features`.
