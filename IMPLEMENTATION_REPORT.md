# Implementation report: Claude Code feature parity

Branch `feature/claude-code-parity` · December 2026 · Agent SDK 0.3.353 / Claude Code 2.1.353

## Summary

Atelier now manages Claude Code's extension system (plugins and marketplaces, MCP servers, skills, subagents, slash commands, hooks), supports Claude's interactive tools (AskUserQuestion, plan approval), file checkpoints (restore files), and shows usage, notices and diagnostics. Everything goes through Claude Code's own files, CLI commands and SDK APIs; nothing is simulated.

The security work came first: a content-hashed **project trust gate** that keeps a repository's hooks, MCP servers, permission rules, skills, agents, commands and CLAUDE.md switched off until the user reviews and trusts them, path/link hardening for every config write, a sanitised child environment, and native confirmations before anything executable is added.

The per-feature status is in [FEATURE_COMPATIBILITY.md](FEATURE_COMPATIBILITY.md). Security model: [SECURITY.md](SECURITY.md). User guides: [PLUGIN_SYSTEM.md](PLUGIN_SYSTEM.md), [MCP_GUIDE.md](MCP_GUIDE.md).

## Starting point

- `AUDIT_REPORT.md` and `atelier-audit-fixes.patch` from the independent audit were applied unchanged as the first commit (`ff7d0ce`).
- Baseline after the patch: build ok, `test:agent` 24/24, `test:audit` 11/13 (C and D open, as the report says).
- Discovered while testing: inherited `CLAUDE_*` variables in a developer shell change Claude Code's trust behaviour and had made an earlier security result look better than it was. All e2e tests now run through `tests/run-e2e.mjs` with a clean environment and a temporary home folder.
- The UI redesign (separate branch) was rebased onto this branch; the new screens use its primitives.

## What was built

| Area | Main files |
|---|---|
| Trust gate, review, revoke | `src/main/trust.ts`, `agent.ts` (`projectTrusted`), `main.ts` (native dialog), `extensions/TrustPanel.tsx` |
| Safe config I/O | `src/main/claudeConfig.ts` |
| Child environment | `src/main/env.ts`, `auth.ts` |
| Skills / agents / commands / hooks | `src/main/extensions.ts`, `extensions/DocsSection.tsx`, `HooksSection.tsx` |
| MCP | `src/main/mcp.ts`, `extensions/McpSection.tsx` |
| Plugins & marketplaces | `src/main/plugins.ts`, `extensions/PluginsSection.tsx` |
| Live view of what Claude Code loaded | `AgentManager.inspect()` (commands, agents, MCP status) |
| AskUserQuestion, plan approval | `agent.ts` (`canUseTool`), `PermissionCard.tsx` |
| Restore files (rewind) | `AgentManager.rewindFiles()`, `extensions/ChatExtras.tsx` |
| `/` autocomplete | `extensions/SlashMenu.tsx` |
| Notices, token usage, diagnostics | `agent.ts` (`handleMessage`), `diagnostics.ts`, `ChatExtras.tsx`, `DiagnosticsSection.tsx` |
| IPC validation | `src/main/ipcSchemas.ts` |

Changes to existing components were kept small (navigation entries, one line each for the trust panel, header chip, composer menu, message notices/usage/restore).

## Tests

| Suite | What | Mocked | Linux (sandbox) | Linux CI | Windows CI |
|---|---|---|---|---|---|
| `npm run lint` | eslint (bugs, not style) | – | pass | pass | – |
| `npm run test:unit` | 72 tests: paths, links/junctions, Windows names and paths, front matter, trust fingerprint, env, MCP/plugin parsing, IPC schemas, hooks editing | file system only (real temp dirs) | 72/72 | pass | 72/72 |
| `npm run build` | typecheck + production build | – | pass | pass | pass |
| `npm run test:agent` | 24 checks, existing suite | model only | 24/24 | 24/24 | 24/24 |
| `npm run test:features` | 31 checks, new: trust, slash, skills, agents, MCP connect/fail/tool call, hooks, questions, plan, rewind, parallel chats, restart, plugins | model only | 31/31 | 31/31 | 31/31 |
| `npm run test:audit` | 13 security checks from the audit | model only | 11/13 (C, D known open) | 11/13 | 11/13 (same two) |
| `npm run test:ui` | 15 UI checks over DevTools | model only | 15/15 | 15/15 | not run (Linux/Xvfb harness) |
| packaged smoke test | installer build, launch, one agent turn | model only | – | – | pass |

"Model only" means: the Anthropic API is replaced by `tests/mock-anthropic.mjs`. The Agent SDK and the Claude Code binary are real.

### Windows

The Windows CI job (`windows-latest`, run 50701050291 on commit 23c7050, 2026-12-21) ran unit tests, build, all three e2e suites against the real Windows Claude Code binary, the NSIS installer build and the packaged-app smoke test. **All passed** (audit: the same two known findings C and D as on Linux).

Getting there found one real Windows bug: when a project path is an 8.3 short name (`C:\Users\RUNNER~1\…`), Claude Code treated edits inside the project as outside it and asked for permission even in auto-accept mode. Projects are now stored under their real long path (`realpathSync.native`).

Still not covered on Windows: the UI test (its harness needs Xvfb), a physical Windows PC (only GitHub's runner), PowerShell as Claude Code's shell (the runner uses Git Bash), and MCP servers started through `cmd /c npx`.

No claim of Windows compatibility is made beyond what the Windows CI job shows.

## Bugs found and fixed along the way

- Writing a skill/agent/command/hook followed a `.claude` (or `.claude/skills`) folder that was a link to outside the project. Writes are now anchored at the project root.
- Saving an agent or command dropped simple front-matter keys Atelier does not edit (`color`, `permissionMode`, `disable-model-invocation` …). They are kept now.
- Diagnostics masked secrets only in the detail text, not in the summary line.
- Notice blocks would have been shown as "Thought process" by the chat renderer.

## Not done / limits (also in the matrix)

- Audit **C** (API key readable by shell commands in API-key mode): `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` fixes it but needs bubblewrap on Linux and forces default permission mode, so it is not enabled.
- Audit **D** (shell deletions not tracked / not restored): Claude Code limitation.
- MCP OAuth sign-in, plugin update, marketplace update/remove, marketplace-declared install commands, project/local-scope plugin installs: code exists, not integration-tested.
- Not implemented: plugin user options, MCP reconnect/toggle buttons, background task list with stop, output style picker, editor for permission rules in settings files, user-level CLAUDE.md editor.
- Revoking trust applies from the next message; a running session keeps its config.

## How to install and manage extensions

See [PLUGIN_SYSTEM.md](PLUGIN_SYSTEM.md) (plugins, skills, agents, commands, hooks) and [MCP_GUIDE.md](MCP_GUIDE.md) (MCP servers, Windows examples, troubleshooting).
