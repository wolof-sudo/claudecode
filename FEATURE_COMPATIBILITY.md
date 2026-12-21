# Claude Code feature compatibility

Atelier 0.1 · Claude Agent SDK 0.3.353 · Claude Code 2.1.353 (bundled) · checked 2026-12-21

## How to read this

| Status | Meaning |
|---|---|
| **FULLY IMPLEMENTED** | Built, reachable from the UI, and covered by an integration test that drives the **real Claude Code binary** through the real SDK (model replaced by `tests/mock-anthropic.mjs`). |
| **PARTIALLY IMPLEMENTED** | Works, but parts are missing or only some paths are integration-tested. The gap is named. |
| **NOT IMPLEMENTED** | Claude Code has it, Atelier does not expose it. |
| **UNSUPPORTED BY SDK** | The SDK/CLI offers no way for a host app to do it. |
| **NOT VERIFIED** | Code exists but no test exercises it (e.g. needs a real account, a browser sign-in or real network services). |

"Tested" names the test that proves it: `F:` = `tests/features.e2e.ts`, `A:` = `tests/agent.e2e.ts`, `S:` = `tests/audit.e2e.ts`, `U:` = `tests/ui.e2e.mjs`, `unit` = `tests/unit/*`.

**Windows:** the unit, agent, feature and audit suites also run on GitHub's `windows-latest` runner (`.github/workflows/build.yml`). On 2026-12-21 all of them passed there with the real Windows Claude Code binary (audit: same two known findings at the time; both are fixed since). Not covered on Windows: the UI test, a physical PC, PowerShell as the shell, `cmd /c npx` MCP servers. Details in `IMPLEMENTATION_REPORT.md`.

The model is mocked in all tests. That proves Atelier ↔ SDK ↔ Claude Code wiring, not model quality.

## A. Plugins and marketplaces

| Feature | Claude Code | SDK / CLI | Atelier | Tested | Status | Limits / work left |
|---|---|---|---|---|---|---|
| Browse catalog (official directory + added marketplaces) | yes | `claude plugin list --json --available` | Settings → Plugins → Discover (search, paging) | parse: unit | PARTIALLY | Catalog download needs network; list not integration-tested (only parsing). |
| Install | yes | `claude plugin install <id> --json -s <scope>` | Install button, native confirm dialog | F: PL2 | **FULLY** | Atelier never passes `-y`. |
| Marketplace-declared install command | yes | `shownCommand` + `--accept-command <sha256>` | Second native dialog shows the exact command | parse: unit | PARTIALLY | Flow not integration-tested (no test marketplace declares a command). |
| Uninstall | yes | `plugin uninstall` | yes | F: PL5 | **FULLY** | |
| Enable / disable | yes | `plugin enable/disable` | toggle | F: PL4 | **FULLY** | |
| Update plugin | yes | `plugin update` | button | — | NOT VERIFIED | |
| Scope user / project / local | yes | `-s` | scope dropdown | user only: F | PARTIALLY | Project/local scope install not integration-tested. |
| Add / update / remove marketplace | yes | `plugin marketplace add/update/remove --json` | Marketplaces tab, native confirm on add | add: F: PL1 | PARTIALLY | Update/remove not integration-tested. |
| Plugin commands / agents / skills loaded | yes | via settings | listed under Slash commands / Agents (read-only) | F: PL3 | **FULLY** | |
| Plugin hooks and MCP servers | yes | via plugin | run by Claude Code; MCP shown as "provided by a plugin" | — | NOT VERIFIED | |
| Plugin user config (`hasUserConfig`) | yes | interactive only | shown as a flag | — | NOT IMPLEMENTED | No SDK/CLI API to set plugin options non-interactively found. |
| Dependencies between plugins | yes | handled by `claude plugin install` | passes through | — | NOT VERIFIED | |
| Plugin errors | yes | `plugin_errors` in init message | Diagnostics | — | PARTIALLY | Wired, no failing-plugin test. |
| Missing plugin / bad id | – | exit code + message | toast + Diagnostics | F: PL6, unit | **FULLY** | |

## B. MCP

| Feature | Claude Code | SDK / CLI | Atelier | Tested | Status | Limits |
|---|---|---|---|---|---|---|
| stdio servers | yes | `.mcp.json`, `claude mcp add-json` | add/edit/remove, env vars | F: I4, M1 | **FULLY** | |
| HTTP / SSE servers | yes | same | URL + headers, https only (http only for localhost) | unit | PARTIALLY | No live HTTP server in tests. |
| OAuth sign-in | yes | `claude mcp login/logout` | key button per server | — | NOT VERIFIED | Needs a real OAuth server and a browser. |
| Env vars / headers | yes | config | names shown, values never sent to the renderer; empty field keeps stored value | unit | PARTIALLY | |
| Live status, tools, errors | yes | `mcpServerStatus()` | status dot, tool list, error | F: I4, I5, I6 | **FULLY** | |
| Scopes user / local / project | yes | `-s` | scope picker | parse: unit | PARTIALLY | Writes go through the CLI; only reading is unit-tested. |
| Trust / approval of project servers | yes | settings sources | project servers load only when the project is trusted | F: T1, S: A4 | **FULLY** | |
| MCP tool permissions | yes | `canUseTool` | normal permission card | F: M1 | **FULLY** | |
| Reconnect / toggle a server | yes | `reconnectMcpServer`, `toggleMcpServer` | — | — | NOT IMPLEMENTED | Status re-check only ("Check connections"). |
| MCP logs | partly | stderr | Claude Code stderr warnings → Diagnostics | — | PARTIALLY | No per-server log stream from the SDK. |

## C. Skills

| Feature | Claude Code | SDK | Atelier | Tested | Status |
|---|---|---|---|---|---|
| Global / project skills | yes | settings sources | list, create, edit, rename (folder moves), delete | unit + F: I2 | **FULLY** |
| Plugin skills | yes | plugins | shown via plugins | F: PL3 (commands) | PARTIALLY (skills from plugins not shown separately) |
| SKILL.md front matter | yes | – | name, description, allowed-tools, model edited; other keys kept | unit | **FULLY** (file level) |
| Discovery by Claude | yes | – | automatic in Claude Code | F: I2 | **FULLY** |

## D. Subagents

| Feature | Claude Code | SDK | Atelier | Tested | Status |
|---|---|---|---|---|---|
| Built-in agents | yes | `initializationResult().agents` | listed | F: I3 | **FULLY** |
| Custom global / project agents | yes | `.claude/agents/*.md` | create/edit/delete: name, description, tools, model, prompt; unknown keys (color, permissionMode, hooks …) kept | unit + F: I3 | **FULLY** |
| Plugin agents | yes | plugins | listed read-only | F: PL3 | **FULLY** |
| Per-agent permission mode / hooks / MCP | yes | front matter | kept, not editable in the form | unit | PARTIALLY |

## E. Hooks

| Feature | Claude Code | SDK | Atelier | Tested | Status | Limits |
|---|---|---|---|---|---|---|
| Command hooks, all events | yes | settings.json | editor for user / project / local file; event list matches 2.1.353 | unit + F: S2 | **FULLY** | |
| Other hook types (prompt, http, agent) | yes | settings.json | counted and preserved, not editable | unit | PARTIALLY | |
| Plugin / agent / skill hooks | yes | – | run by Claude Code; warned about in trust review | — | NOT VERIFIED | |
| Hook run logs | yes | `includeHookEvents` → `hook_response` | Diagnostics + "Recent hook runs" | F: S3 | **FULLY** | |
| Safe handling of untrusted hooks | – | settingSources | trust gate (see SECURITY.md) | F: T2, S: A1, A5, A6 | **FULLY** | |
| `disableAllHooks` | yes | settings | shown | — | PARTIALLY (no toggle) |

## F. Slash commands

| Feature | Claude Code | SDK | Atelier | Tested | Status |
|---|---|---|---|---|---|
| Custom global / project commands | yes | `.claude/commands` | create/edit/delete incl. argument hint, allowed tools, model | unit + F: S1 | **FULLY** |
| Arguments (`$ARGUMENTS`, `$1`) | yes | expanded by Claude Code | passes through | F: S1 | **FULLY** |
| Plugin commands (`plugin:cmd`) | yes | – | listed and in autocomplete | F: PL3 | **FULLY** |
| Built-in commands (`/compact`, `/context`, …) | yes (subset in SDK) | `supportedCommands()` | in autocomplete; output shown as a notice | — | PARTIALLY (no test per command) |
| Autocomplete | yes | – | `/` menu in the composer from the live list | — (UI) | PARTIALLY (no UI test) |

## G. Everything else

| Feature | Claude Code | SDK | Atelier | Tested | Status | Limits |
|---|---|---|---|---|---|---|
| CLAUDE.md (project) | yes | settingSources | editor in Settings → Projects; loaded only when trusted | S: A1/A5 | PARTIALLY | User `~/.claude/CLAUDE.md` has no editor. |
| settings.json / settings.local.json | yes | settingSources | hooks editable; full view in trust review | unit | PARTIALLY | No general settings editor. |
| Permission rules (allow/ask/deny) | yes | settings | Atelier's own policies (file edits, terminal, network, other); project rules shown in trust review, applied only when trusted | A, S: A2 | PARTIALLY | Rules in settings files are not editable in the UI. |
| Permission modes | yes | `permissionMode` | default / acceptEdits / plan; bypass/auto/dontAsk refused by IPC | A, unit | **FULLY** | |
| Plan mode + approval | yes | `ExitPlanMode` via `canUseTool` | plan card: keep planning (with feedback), approve + ask, approve + auto-accept | F: P1–P5 | **FULLY** | |
| AskUserQuestion | yes | `canUseTool` + `answers` | question card (single/multi, "Other") | F: Q1, Q2 | **FULLY** | |
| Extended thinking / effort | yes | `effort` | effort picker, thinking blocks shown | A | **FULLY** | |
| Model selection | yes | `supportedModels()` | picker per chat | A | **FULLY** | |
| Token usage / context | yes | `result.usage`, `modelUsage` | footer under answers (in/out/% of context) | — | PARTIALLY | `getContextUsage()` breakdown not shown. |
| Compaction | yes | `/compact`, `compact_boundary` | notice in chat | — | PARTIALLY (no test) |
| Resume | yes | `resume` | automatic per chat | A, F: X2 | **FULLY** |
| Fork | yes | `forkSession` | "Retry" / edit message forks | A | **FULLY** |
| Checkpoints / rewind files | yes | `enableFileCheckpointing`, `rewindFiles` | "Restore files" on user messages with preview | F: R1–R5, S: D2 | **FULLY** | Changes by terminal commands are tracked and restored by Atelier itself (not by Claude Code), see SECURITY.md §6. |
| Changes made by terminal commands | no (Claude Code does not track them) | PreToolUse/PostToolUse hooks | listed in the Changes panel and under the command (created / changed / deleted / moved) | S: D, F: R4, unit: shellTracker | **FULLY** on Linux; Windows cmd/PowerShell covered by unit tests on the Windows runner | Background commands, files > 2 MB and skipped folders (node_modules, .git …) are not covered. |
| Rewind conversation | yes | `resumeSessionAt` | edit + resend replaces history | A | **FULLY** |
| Background tasks | yes | `task_*` messages, `stopTask` | notices | — | PARTIALLY | No task list / stop button. |
| Attachments (files, images, PDFs) | yes | prompt content | paperclip, paste (also screenshots), drop | A (files) | PARTIALLY | Image/PDF content not tested with the mock. |
| Web search / fetch | yes | built-in tools | allowed by the "network" policy | — | NOT VERIFIED (needs real network/model) |
| Git | yes | Bash | changes panel shows diffs | A | PARTIALLY | No git UI beyond diffs. |
| Terminal | yes | Bash/PowerShell tools | command output in activity; "open Claude Code in a terminal" | A | PARTIALLY |
| Multiple simultaneous chats | – | one process per turn | yes | F: X1 | **FULLY** |
| Output styles | yes | `output_style` | read (inspect only) | — | NOT IMPLEMENTED (no picker) |
| Status line, keybindings, IDE integration | yes | CLI only | — | — | UNSUPPORTED BY SDK (terminal UI features) |
