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

## Stabilisation (2026-12-21)

After the parity work, the remaining audit findings and release blockers were fixed on this branch before merging to `main`:

| Problem | Root cause | Fix | Files | Regression tests |
|---|---|---|---|---|
| API key readable by shell commands, hooks, MCP servers (audit C / S2) | key passed to Claude Code as `ANTHROPIC_API_KEY`, inherited by every child | local relay with a per-run random token; Claude Code never gets the key | `apiRelay.ts`, `auth.ts` | `S: C`, `unit: apiRelay` (5), agent env check |
| Shell deletions/moves invisible and not restorable (audit D / F3) | Claude Code checkpoints only cover its file tools | scan before/after each Bash/PowerShell call, per-chat content store, restore together with checkpoints | `shellTracker.ts`, `agent.ts`, `ChangesPanel.tsx`, `Activity.tsx`, `ChatExtras.tsx` | `S: D, D2`, `F: R4, R5`, `unit: shellTracker` (17: sh, cmd, PowerShell, git, rename, rapid, parallel, links, 5k files, limits) |
| Same-size rewrites within one timestamp tick missed (found by the Windows CI run) | NTFS times ~15 ms resolution | content compare for recently modified files (git's racy-clean idea) | `shellTracker.ts` | `unit: rapid…`, `timestamp-preserving rewrite` |
| Trust survived changes behind links | links were hashed by target text only | follow links, hash target content, flag outside targets, markers for broken/cyclic links | `trust.ts` | `unit: trust` cases 1–8 |
| Truncated or unreadable config could be trusted | fingerprint marked `truncated` but trust still compared the hash; unreadable files hashed as a constant | `incomplete` fingerprint → status "Cannot be checked", never trusted, grant refused | `trust.ts`, `agent.ts`, `main.ts`, `TrustPanel.tsx` | `unit: trust` limit (exactly 50 / 51 of 50), permission denied, FIFO |
| No schema versioning | `CREATE IF NOT EXISTS` only | numbered migrations in transactions, `user_version`, backup copy, rollback, newer DB refused with a message | `db.ts`, `main.ts` | `unit: db` (8) |
| Quitting during a turn lost the streamed answer | `before-quit` aborted and the process exited before the save | quit waits (≤ 4 s) for turns to stop and save; relay closed | `agent.ts`, `main.ts`, `auth.ts` | `F: Q1` |
| CI: write permission on the Windows build job, tag-pinned actions, audit allowed to fail | — | read-only jobs, separate `release` job (tags, after tests), SHA-pinned actions, typecheck + production `npm audit`, audit required, tag/version check, optional signing secrets | `.github/workflows/build.yml` | the workflow itself |

Not changed on purpose: no auto-updater was added (none existed; out of scope), no UI redesign, no new features.

## Tests

| Suite | What | Mocked | Linux (local container) | Linux CI | Windows CI |
|---|---|---|---|---|---|
| `npm run typecheck` | TypeScript | – | pass | see PR | see PR |
| `npm run lint` | eslint (bugs, not style) | – | pass | see PR | – |
| `npm run test:unit` | 119 tests: paths, links/junctions, Windows names, front matter, trust fingerprint incl. links and limits, env, relay, MCP/plugin parsing, IPC schemas, hooks editing, shell tracking, migrations | file system only (real temp dirs, real shells) | 115 pass, 4 skipped (2 need a non-root user: passed separately as `nobody`; cmd and PowerShell tests need Windows/pwsh) | see PR | see PR |
| `npm run build` | typecheck + production build | – | pass | see PR | see PR |
| `npm run test:agent` | 24 checks | model only | 24/24 | see PR | see PR |
| `npm run test:features` | 34 checks: trust, slash, skills, agents, MCP, hooks, questions, plan, rewind incl. shell move, parallel chats, quit, restart, plugins | model only | 34/34 | see PR | see PR |
| `npm run test:audit` | 14 security checks | model only | 14/14 | see PR | see PR |
| `npm run test:ui` | 15 UI checks over DevTools | model only | 15/15 | see PR | not run (Linux/Xvfb harness) |
| `npm audit --omit=dev` | production dependencies | – | 0 vulnerabilities | see PR | – |
| packaged smoke test | installer build, launch, one agent turn | model only | – | – | see PR |

"Model only" means: the Anthropic API is replaced by `tests/mock-anthropic.mjs`. The Agent SDK and the Claude Code binary are real. The final CI results are recorded in the pull request to `main`.

### Windows

Windows is tested only on GitHub's `windows-latest` runner: unit tests (including real `cmd.exe`, Windows PowerShell and git), build, all three e2e suites against the real Windows Claude Code binary, the NSIS installer build and the packaged-app smoke test. The Windows run already found one real bug in this round (coarse NTFS timestamps, see above) and, earlier, the 8.3 short-path bug (`C:\Users\RUNNER~1\…` made Claude Code treat in-project edits as outside; projects are now stored under their real long path).

Not covered on Windows: the UI test (its harness needs Xvfb), a physical Windows PC (install, upgrade over 0.1.0, uninstall, SmartScreen), PowerShell as Claude Code's own shell (the runner uses Git Bash), MCP servers started through `cmd /c npx`, and the permission-denied trust tests (they use POSIX permissions).

No claim of Windows compatibility is made beyond what the Windows CI job shows.

## Bugs found and fixed along the way

- Writing a skill/agent/command/hook followed a `.claude` (or `.claude/skills`) folder that was a link to outside the project. Writes are now anchored at the project root.
- Saving an agent or command dropped simple front-matter keys Atelier does not edit (`color`, `permissionMode`, `disable-model-invocation` …). They are kept now.
- Diagnostics masked secrets only in the detail text, not in the summary line.
- Notice blocks would have been shown as "Thought process" by the chat renderer.
- Same-size file rewrites within one NTFS timestamp tick were not seen as changes (Windows CI).

## Not done / limits (also in the matrix)

- Audit C remainder: while Atelier runs, a command can send its own API requests through the relay with the token (cannot read the key; token dies with the app).
- Shell tracking does not cover background processes that keep writing after the command returns, files over 2 MB (listed, not restorable) and skipped folders (`node_modules`, `.git`, build output).
- The trust fingerprint covers `.mcp.json` and `.claude/`, not scripts elsewhere in the repo that a hook calls.
- MCP OAuth sign-in, plugin update, marketplace update/remove, marketplace-declared install commands, project/local-scope plugin installs: code exists, not integration-tested.
- Not implemented: plugin user options, MCP reconnect/toggle buttons, background task list with stop, output style picker, editor for permission rules in settings files, user-level CLAUDE.md editor, auto-update.
- Code signing is configured but needs the owner's certificate (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`).
- Revoking trust applies from the next message; a running session keeps its config.

## How to install and manage extensions

See [PLUGIN_SYSTEM.md](PLUGIN_SYSTEM.md) (plugins, skills, agents, commands, hooks) and [MCP_GUIDE.md](MCP_GUIDE.md) (MCP servers, Windows examples, troubleshooting).
