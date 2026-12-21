# Security model

Atelier runs the official Claude Code agent on your computer. Claude Code can run commands, edit files, start MCP servers and run hooks. This document says what Atelier does so that none of that happens without your say, and where the limits are.

Reporting a problem: open a private security advisory on the GitHub repository.

## 1. Project trust gate

A repository can contain Claude Code configuration that runs code by itself: hooks, MCP servers in `.mcp.json`, `apiKeyHelper`/`statusLine` commands, permission rules that pre-approve tools, plugins, skills/commands with `!` shell snippets, agents with their own hooks.

Claude Code, when driven through the SDK, **does not show its own trust dialog**. Verified with a clean environment: with `settingSources: ['user','project','local']` project hooks and `.mcp.json` servers run with zero prompts. So Atelier gates it:

- **Fingerprint.** `src/main/trust.ts` hashes `.mcp.json` and the whole `.claude/` tree (settings, local settings, skills incl. scripts, agents, commands, rules) in a fixed order. Every file is hashed in full. Links are followed the way Claude Code follows them: the hash covers both the link's target text and the content it resolves to, so editing a link target, re-pointing a link, or replacing a file with a link all count as a change. Targets outside the project are hashed too and flagged in the review. Broken links and link cycles are hashed as fixed markers (if a missing target appears later, the hash changes). `CLAUDE.md` files are excluded: they are instructions, not code, and are only loaded when the project is trusted anyway.
- **Fail closed.** If any part cannot be read (permission denied, a FIFO or device file, more than 3000 files, more than 256 MB), the fingerprint is marked incomplete. Such a project is shown as "Cannot be checked", always runs restricted, and cannot be trusted, not even with a stored grant for the same hash. The restricted-mode notice in the chat and Settings → Projects say which file is the problem.
- **Untrusted = restricted.** Until the user trusts a project, every Claude Code session for it runs with `settingSources: ['user']`: no project hooks, MCP servers, permission rules, plugins, skills, agents, commands or CLAUDE.md. Chats still work.
- **Explicit approval in the main process.** The first chat in such a project opens a **native** dialog (not the renderer, so a compromised renderer cannot answer it) that lists every hook command, MCP server command/URL, helper command, permission rule, env var name, plugin and warnings. "Don't trust" is the default button.
- **Change detection.** Trust is stored as the hash. Any change to those files sets the status to "changed" and asks again. Trust granted from Settings re-checks that the files did not change while the dialog was open.
- **Visible and revocable.** Settings → Projects shows the status and the full review, with "Revoke trust". Chats in a restricted project show a "Restricted" chip in the header.
- **Atelier's own edits** (saving a skill, a hook, an MCP server) keep an already trusted project trusted. They never trust an untrusted project.

Tests: `F: T1–T3`, `S: A1, A4, A5, A6`, `unit: trust.test.ts` (link target content, file → link, re-pointed link, broken link, cycles, outside targets, permission denied, FIFO, add/remove/rename, exactly 3000 vs. 3001 files).

Known limits:

- A session that is already running keeps the configuration it started with; revoking trust applies from the next message.
- The fingerprint covers the configuration, not every file it refers to. A hook like `node scripts/check.js` runs a file elsewhere in the repository; if that file changes, trust stays. Review what hook and MCP commands point to before trusting. `.claude/worktrees`, `.claude/node_modules` and `.claude/.git` are not hashed.

### What trust does and does not protect against

Project trust is about **code that runs by itself**: hooks, MCP servers, helper commands, permission rules. It is not a defence against prompt injection. Anything Claude reads (README files, code comments, web pages, MCP tool results, CLAUDE.md of a trusted project) can contain text that tries to steer it. What limits the damage is the permission system: every tool call that is not pre-approved by *you* (Atelier's policies or "Always allow in this chat") goes to a permission card in the main process. An untrusted project cannot add permission rules, and a trusted project's `defaultMode` is ignored (Atelier always sets the mode). If you set the Terminal policy to "allow", a prompt-injected command runs without asking: that is your choice, and Settings warns about it.

## 2. Plugins, marketplaces, MCP servers, hooks

- Nothing is installed or added silently. Plugin install/update, marketplace add, MCP server add/edit and **every new hook command** need a native confirmation that shows exactly what will run.
- Atelier never passes `-y`. If a marketplace declares an install command, Claude Code returns it with a SHA-256; Atelier shows the command in a second native dialog and passes `--accept-command <sha256>` only after you confirm, so a different command cannot be swapped in.
- Marketplace sources are validated: `owner/repo`, `https://`, `git@`, or an absolute path. Plain `http://` and anything starting with `-` are refused (no option injection). Plugin ids are validated against a strict pattern.
- Remote MCP servers must use `https://` (plain `http://` only for localhost). Env var and header names are validated; values must be single-line (no header injection).
- MCP secrets (env values, headers) never reach the renderer: it only sees names. Saving with an empty value keeps the stored secret. Config is passed to `claude mcp add-json` on **stdin**, not on the command line.
- Plugins installed at project scope live in the project's settings and are therefore covered by the trust gate.

## 3. Secrets and environment

- The API key is stored encrypted with Electron `safeStorage` (DPAPI on Windows). **It is never given to Claude Code** (audit C, fixed). In API-key mode Claude Code gets `ANTHROPIC_BASE_URL=http://127.0.0.1:<random port>` and `ANTHROPIC_API_KEY=atelier-relay-<random 192-bit token>`. The relay (`src/main/apiRelay.ts`) in Atelier's main process checks the token in constant time, refuses browser requests (any `Origin` header), replaces the token with the real key and forwards the request to the Anthropic API (or the `ANTHROPIC_BASE_URL` Atelier itself was started with). Shell commands, hooks and MCP servers that Claude Code starts inherit only the token.
- `src/main/env.ts` builds the child environment: it drops `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN(_REFRESH)`, `CLAUDECODE`, `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS`, all `CLAUDE_AGENT_SDK_*` and all `CLAUDE_CODE_*` except an allow-list of deliberate settings (Git Bash path, Bedrock/Vertex/Foundry switches, client certs, …). Windows' case-insensitive names are handled.
- Diagnostics mask things that look like keys or tokens before they are stored or shown.
- **Limits of the relay, stated honestly:** while Atelier runs, a command Claude runs *can* use the token to send its own requests through the relay, billed to your key. It cannot read the key, and the token is worthless after Atelier quits (a new one is made each run). This is the same trade-off Claude Code itself makes when it gives a subprocess network access. `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` was tried as an alternative and rejected: on Linux it needs `bubblewrap` and it forces permission mode `default`.
- Subscription sign-in: Claude Code keeps its own credentials (in `~/.claude`); Atelier never sees or passes them. Commands Claude runs as your user can read files your user can read, including those. That is a property of running an agent as your user, not something Atelier can change.
- Tests: `S: C` (a Bash command prints `$ANTHROPIC_API_KEY` and sees only `atelier-relay-…`), `A:` child env check, `unit: apiRelay.test.ts` (wrong token, browser origin, header stripping, streaming).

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

## 6. Changes made by terminal commands (audit D, fixed)

Claude Code's checkpoints only cover its file tools. Atelier scans the project before and after each `Bash`/`PowerShell` call (`src/main/shellTracker.ts`) and records created, changed, deleted and moved files on the command. The previous content of files up to 2 MB is kept in a per-chat, content-addressed store (`<userData>/chats/.shell-history/<chat>`, max 300 MB, deleted with the chat). "Restore files" puts back both Claude Code's checkpoints and these shell changes.

- Links are never followed when scanning and never written through when restoring; paths outside the project are refused.
- `.git`, `node_modules`, `dist`, `build`, virtualenvs and similar folders are not scanned. Projects with more than 20,000 files are scanned only up to that limit.
- Not covered: changes made by commands that keep running in the background after the tool call returns, files larger than 2 MB (listed, but marked "cannot be restored"), and a rewrite that keeps size, mtime, ctime and inode identical.

## 7. Releases

- CI jobs only have read access. The `release` job runs for `v*` tags after the Linux and Windows jobs passed, checks that the tag matches `package.json`, and creates a **draft** GitHub release with the installer and `SHA256SUMS.txt`.
- **Code signing needs the owner:** add the repository secrets `WIN_CSC_LINK` (base64 of a `.pfx` code-signing certificate, or an https URL to it) and `WIN_CSC_KEY_PASSWORD`. electron-builder then signs the installer and the app for tag builds. Without them the installer is unsigned and Windows SmartScreen warns.
- There is no auto-updater. Users install new versions with the installer; the database is migrated on first start (versioned, with a backup next to the database file, see `src/main/db.ts`).

## 8. Known open items

| Item | Status |
|---|---|
| A command can use the relay token while Atelier runs (audit C remainder) | by design, see §3 |
| Hook/MCP commands pointing to files outside `.claude/` | not fingerprinted, see §1 |
| Running session keeps old config after revoke | by design, applies next message |
| MCP OAuth flow | not verified (needs a real OAuth server) |
| Code signing | configured, needs the owner's certificate (§7) |
| Windows | unit, agent, feature and audit suites pass on GitHub's Windows runner; no test on a physical PC |
