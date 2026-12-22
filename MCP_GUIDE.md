# MCP servers in Atelier

MCP servers give Claude extra tools (a database, GitHub, a browser, your files …). Atelier manages them through Claude Code itself (`claude mcp add-json`, `claude mcp remove`, `claude mcp login`), so they are the same servers the `claude` CLI uses.

Open **Settings → Claude Code → MCP servers**.

## Add a server

Press **Add server** and choose:

- **Transport**
  - `stdio`: a local program Claude Code starts. Command plus one argument per line.
  - `http` (streamable HTTP) or `sse`: a remote server URL. Must be `https://` (plain `http://` only for `localhost`).
- **Scope**
  - **All projects** (`user`): every project. Stored in `~/.claude.json`.
  - **This project, only me** (`local`): stored in `~/.claude.json` under this project.
  - **This project, shared** (`project`): stored in `<project>/.mcp.json`, shared through the repository.
- **Environment variables** (stdio) or **headers** (http/sse), for API keys. Values are sent straight to Claude Code; Atelier's window only ever sees the names. When editing, leave a value empty to keep the stored one.

Saving opens a native confirmation that shows the exact command or URL.

### Windows examples

| Server | Command | Arguments |
|---|---|---|
| npx-based server | `cmd` | `/c` · `npx` · `-y` · `@modelcontextprotocol/server-filesystem` · `C:\Users\me\Documents` |
| Python (uv) server | `uvx` | `mcp-server-fetch` |
| Node script | `node` | `C:\tools\my-server\index.js` |

On Windows, `npx` is a `.cmd` file; starting it through `cmd /c` is the reliable way. Paths with spaces go in one argument line, no quotes needed.

## Status

Each server shows a dot: green = connected, red = failed (with the error), blue = needs sign-in, grey = not checked yet. **Check connections** starts a real Claude Code session (without sending anything to the model) and asks it for the status and tool list of every server. Failures also go to Diagnostics.

Servers provided by plugins are listed separately and managed under Plugins.

## Sign-in (OAuth)

Remote servers that use OAuth need no header. Save the server, then press the key button: Atelier runs `claude mcp login <name>`, which opens your browser. The sign-out button runs `claude mcp logout <name>`. This flow is **not verified** by an automated test yet (it needs a real OAuth server).

## Project servers and trust

Servers in a repository's `.mcp.json` only start once you trust the project (Settings → Projects). Before that they are listed but not started, and a "Restricted" chip shows in chat headers for that project.

## Permissions

The first time Claude wants to use a tool of a server, you get the normal permission card. "Always allow in this chat" remembers it for that chat.

## Troubleshooting

| Symptom | Check |
|---|---|
| failed, "spawn … ENOENT" | the command is not on PATH; use the full path, or `cmd /c npx …` on Windows |
| failed right away | run the command in a terminal to see its error; look in Diagnostics |
| needs-auth | press the key button to sign in |
| project server missing | the project is not trusted |
| remote URL refused when saving | use `https://` |

## Connectors from claude.ai

When Claude Code is signed in with a claude.ai account, it loads the connectors of that account by itself. Settings → MCP servers lists them and can turn off all of them (`disableClaudeAiConnectors`) or single ones (a deny rule for all tools of that connector). Both only affect Atelier; the `claude` CLI and claude.ai keep their own settings.
