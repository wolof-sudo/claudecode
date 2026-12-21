# Security model

Atelier runs the official Claude Code agent on your computer. Claude Code can run commands, edit files, start MCP servers and run hooks. This document says what Atelier does so that none of that happens without your say, and where the limits are.

Reporting a problem: open a private security advisory on the GitHub repository.

## 1. Project trust gate

A repository can contain Claude Code configuration that runs code by itself: hooks, MCP servers in `.mcp.json`, `apiKeyHelper`/`statusLine` commands, permission rules that pre-approve tools, plugins, skills/commands with `!` shell snippets, agents with their own hooks.

Claude Code, when driven through the SDK, **does not show its own trust dialog**. Verified with a clean environment: with `settingSources: ['user','project','local']` project hooks and `.mcp.json` servers run with zero prompts. So Atelier gates it:

- **Fingerprint.** `src/main/trust.ts` hashes `.mcp.json` and the whole `.claude/` tree (settings, local settings, skills incl. scripts, agents, commands, rules). Links are hashed by their target and never followed. `CLAUDE.md` files are excluded from the hash: they are instructions, not code, and are only loaded when the project is trusted anyway.
- **Untrusted = restricted.** Until the user trusts a project, every Claude Code session for it runs with `settingSources: ['user']`: no project hooks, MCP servers, permission rules, plugins, skills, agents, commands or CLAUDE.md. Chats still work.
- **Explicit approval in the main process.** The first chat in such a project opens a **native** dialog (not the renderer, so a compromised renderer cannot answer it) that lists every hook command, MCP server command/URL, helper command, permission rule, env var name, plugin and warnings. "Don't trust" is the default button.
- **Change detection.** Trust is stored as the hash. Any change to those files sets the status to "changed" and asks again. Trust granted from Settings re-checks that the files did not change while the dialog was open.
- **Visible and revocable.** Settings → Projects shows the status and the full review, with "Revoke trust". Chats in a restricted project show a "Restricted" chip in the header.
- **Atelier's own edits** (saving a skill, a hook, an MCP server) keep an already trusted project trusted. They never trust an untrusted project.

Tests: `F: T1–T3`, `S: A1, A4, A5, A6`.

Known limit: a session that is already running keeps the configuration it started with; revoking trust applies from the next message.

## 2. Plugins, marketplaces, MCP servers, hooks

- Nothing is installed or added silently. Plugin install/update, marketplace add, MCP server add/edit and **every new hook command** need a native confirmation that shows exactly what will run.
- Atelier never passes `-y`. If a marketplace declares an install command, Claude Code returns it with a SHA-256; Atelier shows the command in a second native dialog and passes `--accept-command <sha256>` only after you confirm, so a different command cannot be swapped in.
- Marketplace sources are validated: `owner/repo`, `https://`, `git@`, or an absolute path. Plain `http://` and anything starting with `-` are refused (no option injection). Plugin ids are validated against a strict pattern.
- Remote MCP servers must use `https://` (plain `http://` only for localhost). Env var and header names are validated; values must be single-line (no header injection).
- MCP secrets (env values, headers) never reach the renderer: it only sees names. Saving with an empty value keeps the stored secret. Config is passed to `claude mcp add-json` on **stdin**, not on the command line.
- Plugins installed at project scope live in the project's settings and are therefore covered by the trust gate.

## 3. Secrets and environment

- The API key is stored encrypted with Electron `safeStorage` (DPAPI on Windows). It is handed to Claude Code only in the environment of the Claude Code process.
- `src/main/env.ts` builds the child environment: it drops `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN(_REFRESH)`, `CLAUDECODE`, `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, all `CLAUDE_AGENT_SDK_*` and all `CLAUDE_CODE_*` except an allow-list of deliberate settings (Git Bash path, Bedrock/Vertex/Foundry switches, client certs, …). Windows' case-insensitive names are handled.
- Diagnostics mask things that look like keys or tokens before they are stored or shown.
- **Open (audit finding C):** in API-key mode the key is in the Claude Code process environment, so a shell command Claude runs can read it (`printenv ANTHROPIC_API_KEY`). Claude Code 2.1 has `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` for this. Tried on 2026-12-21: it makes test C pass, but on Linux Claude Code then refuses to start without `bubblewrap`, and its documentation says it forces permission mode to `default` (no auto-accept edits, no plan mode). So Atelier does not turn it on; it is passed through if you set it yourself. Its behaviour on Windows is not verified. Subscription sign-in does not have this problem.

## 4. IPC, paths, links

- Every IPC channel validates its input with zod (`src/main/ipcSchemas.ts`), strict objects, length limits, single-line fields where a newline could inject YAML front matter. Calls are only accepted from the app's own page (exact URL match).
- Permission modes that skip prompts (`bypassPermissions`, `dontAsk`, `auto`) cannot be set from the renderer.
- Names of skills, agents, commands and MCP servers are checked (no separators, no leading dot, no Windows reserved names like `CON`).
- Every write goes through `safeJoin`, which refuses `..`, absolute paths, other drives, NUL bytes and **symlinks/junctions that lead outside** the anchor. For project scope the anchor is the project folder itself, so a `.claude` or `.claude/skills` that is a link to somewhere else is refused (found by a unit test and fixed). Files are written atomically and never through a link. Invalid JSON is never overwritten.
- Deleting a skill that is a link removes the link, never the target; if the link leads outside the project the delete is refused.

## 5. Permissions cannot be bypassed from the UI

- Tool approval happens in `canUseTool` in the main process. The renderer can only answer a pending request by its random id.
- `ExitPlanMode` is never auto-approved; leaving plan mode needs an explicit choice on the plan card. `AskUserQuestion` is answered, not "allowed".
- Enter on a permission card only acts when focus is on the card (audit S7), so typing in the composer cannot approve a tool.
- "Always allow in this chat" grants are per chat and removed when the chat is deleted.

## 6. Known open items

| Item | Status |
|---|---|
| API key readable by shell commands in API-key mode (audit C) | open, see §3 |
| Files deleted by shell commands are not shown as changes and not restored by "Restore files" (audit D) | open; Claude Code limitation for rewind |
| Running session keeps old config after revoke | by design, applies next message |
| MCP OAuth flow | not verified (needs a real OAuth server) |
| Windows | unit, agent, feature and audit suites pass on GitHub's Windows runner; no test on a physical PC |
