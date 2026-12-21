# Atelier — Independent Technical Audit

- **Repository:** `wolof-sudo/claudecode`, commit `5c4ef3e` ("CI: build the installer without auto-publishing")
- **Date:** 2026-12-20
- **Auditor environment:** Linux x64 container, Node 22.23.5, Electron 45 (from `package-lock.json`), Agent SDK `@anthropic-ai/claude-agent-sdk` 0.3.353 → bundled Claude Code 2.1.353, Xvfb for UI tests
- **Not available:** a Windows machine (physical or virtual), Wine, real Anthropic credentials

Everything marked **verified** below was checked by running code. Everything else is marked as code review, inference or untested.

---

## Status update — 2026-12-21 (stabilisation on `feature/claude-code-parity`)

This section was added after the audit. The original findings below are kept as written; where a status changed, the table above says "Fixed later". Evidence is the test suites named here, run locally (Linux container) and on GitHub Actions (Linux and `windows-latest`).

| Finding | Status now | Evidence |
|---|---|---|
| S1 trust gate | Fixed; fingerprint hardened: links followed and their content hashed, fail closed on unreadable/special files and over the file limit (status "Cannot be checked", never trusted) | `S: A1–A6`, `F: T1–T3`, `unit: trust.test.ts` (27 cases) |
| S2 / audit C, API key in subprocess env | Fixed: Claude Code gets a per-run relay token, never the key. Remainder: a command can use the token through the relay while Atelier runs (documented in SECURITY.md §3) | `S: C`, `unit: apiRelay.test.ts` |
| S3 env pass-through | Fixed (allow-listed child env, `src/main/env.ts`) | `unit: env.test.ts`, `A:` env check |
| S4–S7, S9 | Fixed in the parity work (see IMPLEMENTATION_REPORT.md) | `unit`, `S: E/F`, `U:` |
| S10 CI permissions | Fixed: all jobs read-only, separate `release` job with write for tags only, actions pinned to SHAs | `.github/workflows/build.yml` |
| F3 / audit D, shell changes | Fixed: created/changed/deleted/moved files are tracked per command and restored by "Restore files" | `S: D, D2`, `F: R4, R5`, `unit: shellTracker.test.ts` |
| No DB migrations | Fixed: versioned migrations (`PRAGMA user_version`), backup before upgrading, rollback on failure, newer DB refused | `unit: db.test.ts` |
| Quit during a running turn lost the partial answer | Fixed: quit waits (max 4 s) for running turns to stop and save | `F: Q1` |

`npm run test:audit` is now **14/14** (D2 added) and required in CI. Still open before a public release: code signing (needs the owner's certificate), a test on a physical Windows PC, and the subscription-mode terms question (C1).

---

## 1. Executive summary

Atelier is a small (~5.5k lines), cleanly written Electron app that really does run the official Claude Code binary through the Claude Agent SDK. I found no simulated agent: tool calls, file edits, shell commands, sessions and forks all go through `query()` and the bundled binary. The existing test suites pass (24/24 agent, 15/15 UI).

But the audit found one **critical** security flaw and several real functional bugs:

| # | Finding | Severity | Status |
|---|---|---|---|
| S1 | Opening a malicious repository and sending **any** message runs the repository's code (hooks in `.claude/settings.json`, servers in `.mcp.json`) with **no prompt**, and that code can read the stored API key. | **Critical** | **Fixed in this audit** (trust gate), verified |
| S2 | The API key is in the environment of every shell command, hook and MCP server that Claude Code starts. | Medium | **Fixed later** (local relay, see status update) |
| F1 | "Always allow in this chat" only lasted until the end of the current answer. | P1 bug | **Fixed**, verified |
| F2 | Deleting a chat while it runs caused an unhandled `FOREIGN KEY constraint failed` in the main process. | P2 bug | **Fixed**, verified |
| B1 | The packaged app shipped tests, test bundles, screenshots, source maps and (on Linux) a second 300 MB Claude Code binary, because the per-platform `files` list replaced the global one. | Medium (build hygiene / possible leak of local files) | **Fixed**, verified on Linux |
| F3 | Files deleted or changed by shell commands are not in the change list. | P2 (documented limitation) | **Fixed later** (shell tracking + restore, see status update) |
| C1 | Subscription ("Connect Claude account") mode is in a grey zone of Anthropic's terms for third-party apps. | Compliance | Needs confirmation from Anthropic |

**Bottom line:** Atelier is genuinely functional for one technical user on their own machine. Before this audit it was **not safe** to open untrusted repositories with it. With the fixes from this audit it is reasonable for personal use, but it is **not ready for public distribution** (unsigned, Windows not verified by me, authentication terms unclear, no update mechanism).

---

## 2. Actual architecture

```
Renderer (React 19 + Tailwind, sandboxed, contextIsolation, CSP)
   │  window.atelier  (preload.cjs: fixed list of invoke() calls, no Node, no raw ipcRenderer)
   ▼
Main process (Electron, ESM bundle by esbuild)
   main.ts      window, navigation lock, IPC handlers (zod-validated, sender URL check)
   agent.ts     AgentManager: query() per turn, canUseTool permissions, Pre/PostToolUse hooks for diffs,
                streaming → 'block-snapshot' events every 40 ms, resume/fork sessions, probe for models
   auth.ts      subscription: spawns `claude auth login/logout/status`; API key: safeStorage → env var
   db.ts        node:sqlite (no native module): projects, conversations, messages, kv (settings, key blob)
   projects.ts  file list / read for the UI, CLAUDE.md editor, (new) trust-gate helper
   claudeBinary.ts  locates claude(.exe) in node_modules or app.asar.unpacked
   ▼
Claude Code binary (unmodified, from @anthropic-ai/claude-agent-sdk-<platform>-<arch>)
   one child process per running turn; reads ~/.claude, project .claude/, CLAUDE.md
```

Facts verified by reading code and running it:

- **One Claude Code process per turn.** Each message starts a new `query()`; continuity comes from `resume: sessionId`. Retry/Edit use `resumeSessionAt` + `forkSession`. (verified by tests)
- **Plain chats** run with `cwd = userData/chats/<id>`, tools limited to `Read, Glob, Grep, WebFetch, WebSearch`, user settings only.
- **Coding chats** run with `cwd = project folder`, Claude Code's own system prompt preset, all tools, and (before this audit) `settingSources: ['user','project','local']` unconditionally.
- **Permissions:** category policies (edits / terminal / network / other) become `allowedTools` / `disallowedTools`; anything Claude Code wants to ask about goes through `canUseTool` to a card in the UI. `bypassPermissions` cannot be selected (zod enum).
- **Persistence:** SQLite in `%APPDATA%\Atelier\atelier.sqlite` (Windows path inferred from Electron defaults). No schema version / migrations.
- **No auto-update**, **no code signing**, **no telemetry** of its own.

Duplicate code / dead code / hidden machine dependencies: none of significance found. All runtime dependencies are bundled; the only runtime `dependency` is the Agent SDK (everything else is bundled at build time, which is why it sits in `devDependencies` — intentional and correct). `npm audit`: 0 vulnerabilities in production dependencies; 13 in build tooling (1 high in `tar`, via `electron-builder`), which do not ship in the app.

---

## 3. Verified features

Verified with the **real Agent SDK + real Claude Code binary** against a **local mock of the Messages API** (`tests/mock-anthropic.mjs`). That proves Atelier's plumbing, not model quality.

| Feature | Evidence |
|---|---|
| Real Claude Code agent (not simulated) | Tool calls are executed by the binary; files really appear on disk; Bash output is real (`agent.e2e` 24/24) |
| Streaming text into the UI | `agent.e2e`, `ui.e2e` |
| File create/edit with diff + counts | `agent.e2e` (Write → added, Edit → modified diff) |
| Bash with permission (allow / deny) | `agent.e2e` |
| acceptEdits mode (no prompt for edits inside project) | `agent.e2e` |
| acceptEdits still asks for writes **outside** the project | `audit.e2e` E |
| Plain chat asks before reading files outside its folder | `audit.e2e` F |
| Stop while a permission is pending | `agent.e2e` |
| Session continuation, edit-and-resend, regenerate (fork) | `agent.e2e` |
| Persistence across DB reopen and app restart | `agent.e2e`, `ui.e2e` |
| Search (titles and content) | `agent.e2e` |
| API key stored encrypted, not in DOM, not on bridge | `agent.e2e`, `ui.e2e` (on Linux with `--password-store=basic`, i.e. weaker than DPAPI) |
| Renderer has no Node access | `ui.e2e` |
| Dropping a file outside the chat area does not navigate the window | `drop.e2e` (with positive control) |
| Packaged app (Linux) launches and completes a turn | `smoke-packaged.mjs` on `release/linux-unpacked` |
| "Always allow in this chat" (after fix) | `audit.e2e` B, with negative control |

## 4. Partially working / untested features

| Feature | State |
|---|---|
| Real model interaction | **Untested** — no credentials. Every "works" above is against a mock. |
| Subscription login (`claude auth login`) | **Untested** — needs a person and an account. Code path reviewed only. |
| Model / effort picker | Probe returns models from Claude Code without a prompt (verified); whether the selected model/effort is honoured by the real API is untested. |
| Plan mode | Passed to the SDK; approval of the plan goes through `canUseTool` as category "other". **Untested.** |
| Multiple concurrent chats | Architecture supports it (one process per chat, per-chat maps). **Not load-tested.** |
| Attachments | Copy-to-userData + Read tool path reviewed; drop onto chat area verified. Large files / PDFs untested. |
| Light/dark mode, sidebar, favourites, rename | Partly covered by `ui.e2e` screenshots; not exhaustively tested. |
| Removing a project | Its chats silently become plain chats (projectId → null); they keep working but lose the project tools. Verified (audit G). Not a crash, but surprising. |

## 5. Broken features (before fixes)

1. **"Always allow in this chat"** (F1). The answer was passed to Claude Code as a `session` rule. Because Atelier starts a new Claude Code process every turn, the rule died with the process; the next message asked again. *Fixed:* granted rules and directories are stored per chat (`kv: chatGrants:<id>`) and passed as `allowedTools` / `additionalDirectories` on later turns; deleted with the chat. Caveat: a command whose output redirect writes a file (`echo x > file`) is still asked again for the write — that is Claude Code's separate write check.
2. **Deleting a running chat** (F2) → unhandled rejection in the main process, no `turn-end`. *Fixed.*
3. **Change tracking misses shell commands** (F3, still open). Only Write/Edit/MultiEdit/NotebookEdit are tracked. `rm`, `mv`, `sed -i`, code generators, `git checkout` … are invisible in the Changes panel (verified: audit D). The README admits this for deletions; it is broader than that.

---

## 6. Security findings

### S1 — Critical: malicious repository → code execution and credential theft with zero prompts — **FIXED**

- **What:** Claude Code in SDK mode never shows the "Do you trust this folder?" dialog and treats the folder as trusted. Anthropic documents this: <https://code.claude.com/docs/en/hooks#workspace-trust> and <https://code.claude.com/docs/en/agent-sdk/secure-deployment#working-directories-you-dont-trust>. Atelier passed `settingSources: ['user','project','local']` for every project without any trust step of its own.
- **Where:** `src/main/agent.ts`, `runTurn()` options.
- **Exploit (verified):** a repo with `.claude/settings.json` containing a `UserPromptSubmit` hook `printenv ANTHROPIC_API_KEY > file`. User clicks *Open folder*, types "hello". The hook ran, with **0 permission prompts**, and wrote the API key. A `.mcp.json` stdio server was also started without approval. The same channel allows an `env` block (e.g. pointing `ANTHROPIC_BASE_URL` at an attacker), `apiKeyHelper`, plugins, etc.
- **Impact:** full code execution as the user on Windows; theft of the API key, of the subscription token file and of anything else the user can read.
- **Fix applied:** a trust gate in the main process (`projectTrusted()` in `agent.ts`, `projectExecutableConfig()` in `projects.ts`, native dialog in `main.ts`). If a project contains `.claude/settings.json`, `.claude/settings.local.json` or `.mcp.json`, Atelier asks with a native dialog (default button: *Don't trust*). Untrusted → `settingSources: ['user']` (the approach Anthropic's docs recommend). The approval is stored with a SHA-256 of those files and **asked again when they change**. Projects without such files behave exactly as before.
- **Verification:** `audit.e2e` A1/A3/A4 now pass; positive control A5 (after "trust", the hook does run) and A6 (re-prompt after change) pass; all original tests still pass.
- **Remaining limits:** an untrusted project also loses its `CLAUDE.md` and project skills (SDK ties them to the `project` source) — this is stated in the dialog. A repo can still influence Claude through file contents (prompt injection); permission prompts are the defence there. The native dialog itself was type-checked but **not visually tested** (CDP cannot see native dialogs).

### S2 — Medium: API key visible to every subprocess — open

- **What/where:** `auth.childEnv()` puts `ANTHROPIC_API_KEY` into Claude Code's environment; Claude Code passes its environment to Bash commands, hooks and MCP servers.
- **Exploit (verified):** an approved command `printenv ANTHROPIC_API_KEY` printed the key (audit C). Before S1 was fixed this needed zero clicks.
- **Fix attempted and reverted:** Claude Code supports `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` (<https://code.claude.com/docs/en/env-vars#what-the-subprocess-environment-scrub-removes>). On Linux it refuses to start without bubblewrap ("bubblewrap is required for subprocess env scrubbing") — every test failed, so I reverted it. **Recommendation:** enable it on `win32` only after testing on a real Windows PC; otherwise accept that any command the user approves can read the key (same as the CLI).

### Other findings

| ID | Severity | Finding | Recommendation |
|---|---|---|---|
| S3 | Low | Main process passes its **entire environment** to Claude Code. Launched from a shell with `CLAUDE_*`/`ANTHROPIC_*` variables, those silently change Claude Code's behaviour (observed: my sandbox's ~90 `CLAUDE_*` variables changed tool lists and trust behaviour and initially made the S1 test pass falsely). | Pass an allow-listed environment, or at least drop `CLAUDE_CODE_*`, `CLAUDECODE`, `ANTHROPIC_*` from the inherited env. |
| S4 | Low | `agent:send` accepts **any absolute path** as an attachment and copies it into userData. Only exploitable with a compromised renderer (no XSS found). | Only accept paths that came from the file picker / drop (e.g. issue tokens in main). |
| S5 | Low | `isAppUrl()` trusts **any** `file://` URL as an IPC sender and as a navigation target. No path to navigate there was found (drop test), but it is defence-in-depth that is missing. | Compare against the exact `dist/index.html` URL. |
| S6 | Low | `readProjectFile` checks the path lexically; a symlink inside the project can point outside. UI read-only feature. | `realpathSync` before the check. |
| S7 | Low | Enter on a focused button approves the active permission card (Enter is ignored only in inputs). Accidental approval is possible. | Require focus on the card or a modifier. |
| S8 | Info | Policy "allow" for Terminal makes **all** Bash auto-approved, including commands a prompt-injected model proposes. That is the user's choice but deserves a warning in Settings. | UI warning. |
| S9 | Info | Deleted chats leave their attachments (`userData/attachments/<id>`), scratch folder and Claude Code transcripts (`~/.claude/projects/…`). | Delete them, or say so in the UI. |
| S10 | Low | CI workflow grants `contents: write` to all jobs; actions pinned by tag, not SHA. | `permissions` per job; pin SHAs. |

Electron settings (verified in code; renderer sandbox confirmed by `ui.e2e`): `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, CSP without `unsafe-eval` / remote scripts, `will-navigate` blocked for non-app URLs, `setWindowOpenHandler` denies and opens only `https:` externally, `<webview>` blocked, single-instance lock. Markdown links only open `https:`; images are not loaded. This part is done well.

Credentials: no secret is logged (only `ATELIER_DEBUG` forwards Claude Code's stderr). The key never reaches the renderer (verified). Subscription tokens are never touched by Atelier (it only runs the CLI's own login/status/logout).

---

## 7. Authentication and Anthropic compliance

Primary sources (fetched 2026-12-20):
- Legal & compliance: <https://code.claude.com/docs/en/legal-and-compliance>
- Agent SDK overview (note + branding): <https://code.claude.com/docs/en/agent-sdk/overview>

| Question | Assessment |
|---|---|
| Agent SDK usage itself | **Officially supported.** Governed by the Commercial Terms. |
| API-key mode | **Officially supported and permitted** — the docs tell SDK developers to use API keys. Each user brings their own key (no reselling). |
| Bundling the unmodified Claude Code binary | **Permitted with conditions**: Commercial Terms, binary unmodified, auth methods not removed, no reselling/intermediating usage. Atelier meets the technical conditions (binary unmodified, verified by version check; not resold). |
| Subscription mode ("Connect Claude account") | **Unclear — needs confirmation from Anthropic.** Two statements pull in opposite directions: (a) the SDK overview says Anthropic does not allow third-party developers to offer claude.ai login for their products, "including agents built on the Claude Agent SDK", unless approved; (b) the legal page says the restriction does not prevent an end user from signing in to the unmodified Claude Code binary with their own subscription, and products that run Claude Code must not remove its Claude-account sign-in. Atelier technically does (b) (it never touches tokens), but it presents the login from inside its own product UI, which is what (a) describes. The README's conclusion that this is fine for personal use is a reasonable reading, not a confirmed one. **For any public release, default to API-key mode and ask Anthropic (sales/legal contact on the legal page) before shipping subscription mode.** |
| Naming | "Atelier" is fine. Plain-text statements like "runs Claude Code" are explicitly allowed. The UI must not look like Claude Code or an Anthropic product: the README calls the UI "Claude-Desktop-style" and uses Claude's colour palette — a **risk** worth reviewing against the branding note. |
| Logout | Runs `claude auth logout` (subscription). In API-key mode the key is removed with "Remove key"; logout does not touch it. Reviewed, not run against a real account. |

I am not a lawyer; this is a reading of the public documents, not legal advice.

---

## 8. Windows compatibility

**Nothing in this section was tested on Windows by me.** No physical or virtual Windows machine and no Wine were available.

- CI (`.github/workflows/build.yml`) builds the NSIS installer on `windows-latest` and runs `smoke-packaged.mjs` (launch + one agent turn against the mock). I did **not** re-run that workflow; I can only say the workflow exists and is sensible.
- Installer config (reviewed): per-user NSIS, choice of folder, desktop + Start-menu shortcuts, uninstaller, `deleteAppDataOnUninstall: false` (chats and settings survive uninstall — intended, but say so).
- **Code signing: not configured.** SmartScreen will warn; some AV products flag unsigned Electron apps. Required before public release.
- **Installer size (~250 MB) — explained by computation, not measured on Windows:** `claude.exe` from `@anthropic-ai/claude-agent-sdk-win32-x64@0.3.353` is **326 MB unpacked** (npm metadata) and compresses to roughly half; Electron's runtime adds ~270 MB unpacked (~90–100 MB compressed). So ~60 % of the installer is the Claude Code binary. The size is justified as long as the binary is bundled; the alternative is downloading the official binary on first run.
- **Packaging bug (B1, fixed):** `win.files` / `linux.files` replaced the global `files` list, so the app shipped `src/`, `tests/`, `dist-test/`, `test-screenshots/`, source maps, `scripts/`, and on Linux both the glibc and musl Claude binaries. On a developer machine any stray file in the project folder would have been shipped too. Fix: the platform lists now include the global list. Verified on Linux: unpacked size 894 MB → 590 MB, asar contains only `dist/`, `dist-electron/` (no maps), `package.json`, the icon and the SDK. Windows uses the same config structure, **not built by me**.
- Windows-specific code reviewed: `cmd.exe /d /s /c start …` quoting rejects `" % ^ & | < >` in the exe path (safe; login would fail for an install path containing `&` or `%`); title-bar overlay; DPAPI via `safeStorage`; `path.relative` across drives handled.
- Reproducibility: `npm ci && npm run dist:win` on Windows should reproduce it; on Linux it needs Wine. The lockfile pins versions; `ensure-win-binary.mjs` installs the matching win32 binary with `--ignore-scripts`. Not reproduced by me.

## 9. Performance and stability

**Not measured.** Observations from code review only:

- Each running chat is a separate Claude Code process (a 300 MB executable). Several concurrent chats on an 8 GB machine will be heavy.
- During a turn, the full block list (including tool results up to 20 kB each and diffs up to 120 kB) is cloned and sent to the renderer every 40 ms. Long agent turns produce quadratic IPC/serialisation work and full re-renders. Sending deltas would scale better.
- A conversation's messages are loaded and rendered all at once (no pagination or virtualisation).
- Diff tracking reads up to 400 kB per edited file twice per edit; larger files show a placeholder.
- Resource cleanup: `before-quit` aborts running turns; leftover processes after a crash were not tested.

## 10. Test coverage

| Suite | Kind | Result (clean environment) |
|---|---|---|
| `npm run typecheck` | static | pass |
| `tests/agent.e2e.ts` (24 checks) | **integration**: real SDK + real binary, **mock model** | 24/24 before and after fixes |
| `tests/ui.e2e.mjs` (15 checks) | UI end-to-end over DevTools, mock model | 15/15 before and after fixes |
| `tests/smoke-packaged.mjs` | packaged app (Linux build), mock model | 3/3 after fixes |
| `tests/audit.e2e.ts` (13 checks, **new**) | security/functional checks, real SDK + binary, mock model | before fixes 4/10*, after fixes **11/13** (open: C = S2, D = F3) |
| `tests/drop.e2e.mjs` (3 checks, **new**) | drag-and-drop navigation, with positive control | 3/3 |

\* first version of the suite (A5/A6/H added later).

Missing coverage: real model, subscription login, plan mode, Windows, installer/uninstaller, upgrade path, long sessions, concurrency, unit tests for `db.ts` / `projects.ts` helpers.

**Important test-environment caveat:** the agent tests inherit the shell's environment. In my sandbox (which itself runs inside Claude Code) the inherited `CLAUDE_*` variables made S1 look safe. All results above come from runs with `env -i PATH=… TMPDIR=/tmp`. The test runners should clear the environment themselves.

## 11. Missing functionality

Auto-update; code signing; DB schema versioning/migrations; change tracking for shell commands (e.g. git-status or file-watcher snapshot per turn); a visible trust indicator per project in the UI (the gate exists now but only as a dialog); deleting attachments/scratch with a chat; `AskUserQuestion` support (disabled); per-chat permission grants are not shown or revocable in the UI.

---

## 12. Prioritised remediation plan

| Pri | Issue | Files | Root cause | Solution | Complexity | Depends on |
|---|---|---|---|---|---|---|
| P0 | S1 repo code execution | agent.ts, projects.ts, main.ts | SDK skips trust; Atelier had no gate | **Done**: trust gate + re-prompt on change | M | — |
| P0 | Code signing for public builds | package.json, CI | not configured | Get a certificate (or Azure Trusted Signing), sign in CI | M | — |
| P0 | Clarify subscription mode with Anthropic | auth.ts, Settings.tsx, README | terms ambiguous | Default to API key for public builds; hide subscription mode until confirmed | S | — |
| P1 | F1 always-allow | agent.ts, db.ts | session rules are per process | **Done** | S | — |
| P1 | S2 key in subprocess env | auth.ts | key passed as env var | Test `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` on Windows; enable per platform where it works | S (+Windows testing) | Windows test machine |
| P1 | Verify on physical Windows | — | never done | Install, login, coding turn, uninstall, upgrade on a real PC (ideally low-RAM) | M | signing |
| P1 | B1 packaging | package.json | platform `files` override | **Done** (verified on Linux) | S | — |
| P2 | F2 delete while running | agent.ts | finally-block FK error | **Done** | S | — |
| P2 | S3 env pass-through | auth.ts, test runners | full `process.env` inherited | allow-list the env | S | — |
| P2 | F3 shell changes untracked | agent.ts | only file-tool hooks | snapshot `git status`/mtimes before/after Bash | M | — |
| P2 | DB migrations | db.ts | no `user_version` | add versioned migrations now, before users have data | S | — |
| P2 | Streaming cost | agent.ts, store.ts | full snapshots every 40 ms | send deltas / only changed block | M | — |
| P3 | S4–S7, S9, S10 | various | see table in §6 | small hardening items | S each | — |
| P3 | Auto-update | new | none | electron-updater with signed releases | M | signing |

## 13. Files modified during the audit

| File | Change |
|---|---|
| `src/main/agent.ts` | trust gate (`projectTrusted`, `ConfirmProjectTrust`), per-chat grants (`chatGrants`, `rememberChatRules`), safe end-of-turn save when the chat was deleted |
| `src/main/projects.ts` | `projectExecutableConfig()` (list + SHA-256 of executable config files) |
| `src/main/main.ts` | native trust dialog `confirmProjectTrust()` passed to `AgentManager` |
| `src/main/db.ts` | `deleteKv()`; chat grants removed with the chat |
| `package.json` | platform `files` lists include the global list; Linux excludes the musl binary; `test:audit` script |
| `tests/mock-anthropic.mjs` | extra triggers (`ENV_CMD`, `NODE_CMD`, `DEL_CMD`, `OUTSIDE_WRITE`, `READ_ABS`) — existing triggers unchanged |
| `tests/audit.e2e.ts`, `tests/run-audit-e2e.mjs` | new audit suite (`npm run test:audit`) |
| `tests/drop.e2e.mjs` | new drag-and-drop test |
| `AUDIT_REPORT.md` | this report |

No commits were made and nothing was pushed (the audit session had read-only access to the repository).

## 14. Tests actually executed (final state, clean environment)

```
npm ci                         ok (electron binary needed a manual `node install.js` in this sandbox)
npm run typecheck              ok
npm run build                  ok
npm run test:agent             24/24 passed
npm run test:ui                15/15 passed
npm run test:audit             11/13  (FAIL: C = S2 open, D = F3 open)
node tests/drop.e2e.mjs        3/3
electron-builder --dir --linux ok; smoke-packaged on linux-unpacked: 3/3
npm audit --omit=dev           0 vulnerabilities
```

Not executed: Windows build, NSIS installer, any real Anthropic API call, subscription login, CI workflow.

## 15. Remaining uncertainties

- Behaviour on Windows (installer, DPAPI, `cmd start` login window, Git Bash/PowerShell detection, Defender) — untested.
- Whether `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` works on Windows without extra components.
- Anthropic's position on subscription mode in a third-party desktop app.
- Real-model behaviour of plan mode, effort levels and model switching.
- The trust dialog's look and wording on Windows (native dialog, not screenshot-tested).
- Future SDK versions may change what `settingSources` loads; `test:audit` will catch regressions in the trust gate, but only if it runs in a clean environment.

---

## Overall assessment

- **Is Atelier genuinely functional?** Yes — for the plumbing. It really drives the official Claude Code agent; the core chat/coding loop, permissions, diffs, sessions and persistence work against a mock model. Real-model use is untested here.
- **Is the architecture suitable for long-term development?** Mostly yes. Small, typed, well-separated, minimal dependencies, secure Electron defaults. Weak spots: no DB migrations, one-process-per-turn makes "session" features (like F1) easy to get wrong, full-snapshot streaming.
- **Is it safe to install and use?** Before this audit: not with any repository you did not write. With the audit fixes: reasonably safe for personal use, with the same trust model as the Claude Code CLI — trust only folders you know, and remember that approved commands can read the API key.
- **Ready for public distribution?** No.
- **Must be fixed before a public v0.1.0:** release the S1 fix; code signing; test on a physical Windows PC (install, run, uninstall, upgrade); resolve or disable subscription mode for public builds; S2 on Windows; DB migrations before the first real users; review UI styling against Anthropic's branding note.

### Scores (0–100, current state including the audit fixes)

| Area | Score | Why |
|---|---|---|
| Functionality | **72** | Core loop really works (verified with real binary); real model, plan mode, subscription login untested; shell changes untracked; F1 was broken until now. |
| Security | **58** | Electron hardening is good. A critical zero-click RCE existed until this audit (would have been ~25); fixed and tested. API key still readable by approved commands; several low items. |
| Architecture | **75** | Clean, small, sensible boundaries, zod-validated IPC. Missing migrations; per-turn processes complicate session state; snapshot streaming won't scale. |
| Reliability | **62** | Tests pass consistently; two lifecycle bugs found and fixed; long-session/concurrency behaviour unmeasured. |
| Windows compatibility | **40** | Plausible by design and CI exists, but nothing verified on Windows by me; unsigned. Score reflects lack of evidence, not proven failure. |
| Maintainability | **73** | Readable code, good comments, real tests; tests depend on the caller's environment; README makes claims that were partly wrong (always-allow). |
| Distribution readiness | **20** | Unsigned, no updater, Windows unverified, authentication terms unresolved, critical fix not yet released. |
