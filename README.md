# Atelier

A Windows desktop app with a clean chat interface and the **real Claude Code agent** built in.
Normal conversations and coding conversations live side by side: open a project folder and Claude can
read and edit files, run commands, build, test and debug — you approve the sensitive steps.

Atelier does not imitate an agent with plain text-generation calls. Every turn runs the official
Claude Code agent loop through the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)
(`@anthropic-ai/claude-agent-sdk`), which ships the unmodified Claude Code binary.

> Atelier is an independent project. It is not made or endorsed by Anthropic.

---

## Install (Windows x64)

1. Download `Atelier-Setup-<version>-x64.exe` from the latest
   [GitHub Actions run](../../actions/workflows/build.yml) (artifact **Atelier-Windows-x64-installer**)
   or from a [Release](../../releases).
2. Run it. The installer is **not code-signed**, so Windows SmartScreen shows “Windows protected your PC”
   → *More info* → *Run anyway*.
3. Choose the install folder (per-user by default). Start-menu and desktop shortcuts and an uninstaller
   (Settings → Apps) are created.

Nothing else is needed: Electron and the Claude Code binary are bundled. For terminal commands Claude Code
uses Git Bash if installed, otherwise PowerShell.

## Connect your account

Open **Settings → Account** (or click *Connect* on the start screen). There are two options:

| | Claude subscription | Anthropic API key |
|---|---|---|
| Billing | Counts against your Claude Pro/Max/… plan limits | Billed per token to your Claude Console account |
| How it works | **Connect Claude account** opens Claude Code’s own `claude auth login` in a console window. You sign in on Anthropic’s website in your browser (paste the code into the console window if the browser shows one). Claude Code stores its credentials itself in `%USERPROFILE%\.claude\.credentials.json`. | Paste a Console key (`sk-ant-…`). It is encrypted with Electron `safeStorage` (DPAPI on Windows). Claude Code gets only a random token for a local relay in Atelier, which adds the key to each request. |
| What Atelier sees | Nothing secret. It only asks `claude auth status` whether a login exists. | The encrypted blob; the key is decrypted only in the main process. |

**Disconnect** runs `claude auth logout`, **Re-authenticate** runs the sign-in again.
If Anthropic asks you to accept updated terms, use **Open Claude Code in a terminal** once.

### Important: what Anthropic allows

From Anthropic’s [legal & compliance page](https://code.claude.com/docs/en/legal-and-compliance) (checked
December 2026):

- Third-party developers may **not** offer Claude.ai login in their own products or route requests through
  Free/Pro/Max/Ultra credentials on behalf of their users; products built on the Agent SDK should use API keys.
- It is allowed for an end user to sign in to the **unmodified** Claude Code binary with **their own**
  subscription.

Atelier’s subscription mode is built exactly on the second point: it never handles a password or token, never
modifies the binary and only launches Claude Code’s own login. That makes it suitable for **your own personal
use**. If you distribute Atelier to other people, switch the default to API-key mode (or get Anthropic’s
approval first) — otherwise you would be “offering Claude.ai login” in a third-party product.

## Using it

- **Just chat**: ask questions, write, attach documents (PDF, images, text — drag & drop works). Claude reads
  attachments with Claude Code’s Read tool and can search the web (you approve it).
- **Coding**: *Open folder…* in the sidebar or on the start screen. The folder becomes the agent’s working
  directory; `CLAUDE.md`, `.claude/` settings, skills and commands from the project load like in Claude Code.
  - **Ask before changes** (default): every file edit and every non-read-only command needs your approval.
  - **Auto-accept edits**: file edits are applied directly, commands still ask.
  - **Plan only**: Claude explores and proposes a plan; nothing changes until you approve it.
- Activity shows what the agent actually did (read, searched, edited, ran …) — expand a step to see the command,
  output or diff. **Changed files** (header icon) lists every file edited in the chat with +/− counts and diffs.
- **Stop** (Esc) interrupts the agent. **Retry** regenerates the last answer, **Edit** resends a message;
  both fork the Claude Code session at the right point.
- Chats, projects and settings persist across restarts; sessions continue where they stopped.
- Claude Code chats that already exist on the computer (terminal, VS Code, Claude Desktop's Code tab) show up with their
  project and continue in the same session. claude.ai chats and projects are imported from claude.ai's own data export
  (Settings → Import chats).
- **While Claude works** you can keep writing: Enter puts the message in line and it is sent when the turn ends. If the
  turn fails or you stop it, waiting messages go back into the message box. Unsent text belongs to its chat.
- **`@`** in a project chat lists project files to mention; **screenshots** can be pasted straight into the message box.
- **Permission mode** (ask / auto-accept / plan) is set per chat in the message box. The default for new chats is in
  Settings → General. Approving a plan only changes the mode of that chat.
- **Desktop notifications** tell you when Claude is done or needs an answer while Atelier is in the background. They never
  contain commands, file names or chat text except the chat title (Settings → General turns them off).
- Shortcuts: `Ctrl+N` new chat, `Ctrl+K` (or `Ctrl+Shift+P`) command palette for chats, projects and actions,
  `Ctrl+B` sidebar, `Ctrl+,` settings, `Enter` / `Esc` allow / deny a permission request. Right-click a chat or
  project for its actions.

## Features

- Electron app (secure: `contextIsolation`, `sandbox`, no `nodeIntegration`, strict preload API, zod-validated
  IPC, CSP, navigation and pop-ups blocked)
- Own design system (graphite neutrals, verdigris accent, Segoe UI Variable / Cascadia Code) in React + Tailwind:
  light / dark / system theme, command palette, context menus, tooltips, animated but reduced-motion aware,
  native Windows title-bar controls, remembered window size and position
- Sidebar: new chat, search (titles and content), starred, projects with their chats, recents, collapse
- Streaming Markdown with syntax-highlighted code blocks and copy buttons
- Attachments via button or drag & drop
- Model picker and thinking-effort picker filled from Claude Code itself (`supportedModels()`), so only models
  your account can use appear
- Real Claude Code tools: Read, Write, Edit, Bash/PowerShell, Glob, Grep, WebFetch, WebSearch, Task, TodoWrite …
- Permission system on top of the SDK’s `canUseTool` + Claude Code’s own rules: allow once / always in this chat /
  deny; per-category policy (edits, terminal, web, other) in Settings. Bypass mode is never used.
- File-change tracking through the SDK’s `PreToolUse` / `PostToolUse` hooks (added / modified with unified diffs)
- Local persistence with SQLite (`node:sqlite`, no native module); SDK session ids for continuation and forking
- Settings: General, Appearance, Account, Models, Thinking effort, Permissions, Projects (incl. CLAUDE.md editor
  and project trust), Storage, About
- **Claude Code extensions** (Settings → Claude Code), all through Claude Code's own files and commands:
  plugins and marketplaces, MCP servers (stdio / HTTP / SSE, live status, OAuth sign-in), skills, subagents,
  slash commands, hooks, diagnostics. See [PLUGIN_SYSTEM.md](PLUGIN_SYSTEM.md) and [MCP_GUIDE.md](MCP_GUIDE.md).
- `/` autocomplete with every command Claude Code offers in the chat (built-in, custom, plugin, skills)
- Claude's multiple-choice questions (`AskUserQuestion`) and plan approval (`ExitPlanMode`) as cards
- "Restore files" on a message (Claude Code file checkpoints), token / context usage under answers
- **Project trust gate**: a repository's hooks, MCP servers, permission rules, skills, agents, commands and
  CLAUDE.md only load after you review and trust them; changes ask again. See [SECURITY.md](SECURITY.md).

What exactly works and how it was tested: [FEATURE_COMPATIBILITY.md](FEATURE_COMPATIBILITY.md).

## Develop

Requirements: Node.js 22+, npm.

```bash
npm install
npm run dev          # Vite + Electron with reload of the renderer
npm run typecheck
npm run build        # renderer (Vite) + main/preload (esbuild)
npm start            # run the built app
```

Project layout:

```
src/main/        Electron main process
  main.ts          window, lifecycle, IPC (validated)
  history.ts       chats from outside Atelier (transcripts.ts: Claude Code, claudeAiExport.ts: claude.ai)
  agent.ts         Claude Agent SDK integration: query(), streaming, permissions, hooks, sessions
  auth.ts          subscription login via the Claude Code CLI, API key in safeStorage
  claudeBinary.ts  locating/running the bundled Claude Code binary
  db.ts            SQLite persistence
  projects.ts      project file helpers, CLAUDE.md
src/preload/     the only bridge to the renderer
src/renderer/    React UI
src/shared/      shared types
tests/           mock model server + end-to-end tests
```

## Mascot

Klötzli, a small ochre block with a beret, is Atelier's mascot and app icon. One colour
(`--mascot`, `#B8752A`, in `src/renderer/components/mascot/mascot.css`), face cut out of the body,
nine states: default, happy, thinking, working, waiting, sleeping, error, celebrating, curious.

```bash
npm run mascot       # regenerate src/renderer/assets/mascot/*.svg and build/icon*.svg
npm run icons        # also rasterise build/icon.png and build/icon.ico (Linux: xvfb-run -a npm run icons)
```

The SVGs are generated by `scripts/mascot/build-mascot.mjs`; edit the geometry there, not the files.
It lives on the composer of an open chat (watches you type, hops when you send, acts out what Claude is doing,
reacts when a turn ends, follows the pointer with its eyes) and in the sidebar, empty states, the drop zone and
the command palette. Settings › Appearance › Mascot: follow Windows animation effects, always animate, or off.
In the UI use `<Mascot state="thinking" size={32} animated />` or the ready-made pieces in
`components/mascot/MascotParts.tsx`. Animations are CSS only, opt-in, paused while the window is hidden
and off under "reduce motion".

## Build the Windows installer

```bash
npm run dist:win     # -> release/Atelier-Setup-<version>-x64.exe
```

- On Windows this just works.
- On Linux/macOS, `scripts/ensure-win-binary.mjs` fetches the Windows Claude Code binary
  (`@anthropic-ai/claude-agent-sdk-win32-x64`, same version as the SDK) and electron-builder needs **Wine**
  (32- and 64-bit) for the NSIS step.
- The easiest route is CI: every push to `main` builds the installer on `windows-latest` in
  [GitHub Actions](.github/workflows/build.yml), smoke-tests the packaged app (launch + one real agent turn)
  and uploads the `.exe` as an artifact. Pushing a tag `v*` also attaches it to a GitHub Release.

The Claude Code binary is unpacked from `app.asar` (`asarUnpack`) because it is executed as a child process.

## Tests

The tests run the **real** Agent SDK and the **real** Claude Code binary against a small local mock of the
Messages API (`tests/mock-anthropic.mjs`), so they need no account and cost nothing.

```bash
npm run lint
npm run test:unit    # unit tests (plain Node): paths, links/junctions, Windows names, front matter,
                     # trust fingerprint, env sanitising, MCP/plugin parsing, IPC schemas, hooks editing
npm run build
npm run test:features # checks against the real Claude Code binary: trust gate, slash commands, skills,
                      # agents, MCP connect/fail/tool call, hooks, questions, plan approval, rewind,
                      # parallel chats, resume after restart, plugin marketplace install/disable/uninstall
npm run test:audit   # security checks from AUDIT_REPORT.md (all must pass)
npm run test:agent   # 24 checks: streaming, Write/Edit/Bash, permissions allow/deny, acceptEdits,
                     # stop, session continuation, edit/regenerate forks, persistence, search, key storage
npm run test:ui      # drives the built UI over DevTools, restarts the app, saves screenshots
node tests/ui.visual.mjs  # seeds a realistic workspace and screenshots every main screen, light + dark, 900–2560 px
node tests/smoke-packaged.mjs release/win-unpacked/Atelier.exe   # packaged-app smoke test
npm run test:mascot  # mascot SVGs, <Mascot> component, its CSS and the app icon (no build needed)
```

What the tests cannot cover: real model quality, and the interactive browser sign-in of subscription mode
(it needs a person and a Claude account).

## Known limitations

- **Unsigned installer** → SmartScreen warning. Signing is set up in CI and needs the owner's certificate
  (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, see SECURITY.md §7).
- **No auto-update** yet.
- **Changed-files panel** tracks edits made with Claude’s file tools and files that terminal commands
  created, changed, deleted or moved. Not covered: background processes that keep writing after a command
  returns, files over 2 MB (listed, not restorable) and folders like `node_modules` and `.git`.
- **Subscription sign-in** opens a console window (Claude Code’s own flow) instead of an in-app dialog — by
  design, so the app never touches credentials.
- In API-key mode Claude Code only gets a token for a local relay, never the key itself. While Atelier runs,
  a command could still use that token to send API requests (see SECURITY.md §3).
- Conversation titles come from the first message (no extra model call).
- Costs shown by the SDK are estimates and are not displayed for subscription use.
- Only Windows x64 is packaged; the code runs on macOS/Linux in development.
- Tested in CI and on Linux; the Windows build is produced and smoke-tested on GitHub’s Windows runner, not on a
  physical Windows PC.

## License

MIT for Atelier’s own code. The Claude Agent SDK and Claude Code are governed by Anthropic’s terms
(see `node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md`).
