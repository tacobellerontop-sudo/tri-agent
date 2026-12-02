# tri-agent

A small Windows desktop app for CLI coding agents. Pick an agent, a model and a
project folder, and chat with it in a proper chat UI: streamed, rendered
markdown, collapsible tool-call cards with diffs, approve/deny buttons for
permission prompts, and a sidebar with your past conversations.

Supported agents:

| Agent    | npm package                     | Command    |
| -------- | ------------------------------- | ---------- |
| claude   | `@anthropic-ai/claude-code`     | `claude`   |
| opencode | `opencode-ai`                   | `opencode` |
| pi       | `@mariozechner/pi-coding-agent` | `pi`       |

tri-agent uses agents you already have, and can install private copies of
the ones you don't. See [Dependencies](#dependencies).

## Dependencies

Each agent, and the Node.js that runs npm-installed agents, can come from one
of two places. The launcher shows which one is in use and lets you switch:

- **this pc**: an install tri-agent found on your machine. It looks on `PATH`,
  in npm's global folder, and where each CLI's own installer puts it
  (`~\.local\bin` for Claude Code's native installer, `~\.opencode\bin`,
  scoop, pnpm, Volta, bun). Node.js is looked for on `PATH`, in
  `Program Files\nodejs` and in nvm-windows' folder, and must be 18 or newer.
- **tri-agent copy**: a private install in `%LOCALAPPDATA%\tri-agent\deps`.
  Installing an agent from the launcher puts it there with
  `npm install --global --prefix deps\npm` and its own npm cache in
  `deps\npm-cache`, so nothing is added to your global npm folder, npm cache
  or `PATH`. If there's no usable Node.js on the machine (or you pick
  tri-agent's own), the latest Node.js LTS is downloaded from nodejs.org,
  checked against its published SHA-256, and unpacked to `deps\node`.

By default tri-agent uses what it finds on the machine and falls back to its
own copy. Your picks are saved in `deps\settings.json`.

Uninstalling tri-agent deletes `%LOCALAPPDATA%\tri-agent\deps` (see
`build/installer.nsh`); installs it found on your machine are never touched.
The portable `.exe` has no uninstaller, so delete that folder by hand (the
launcher's "tri-agent's folder" link opens it). Auto-updates keep it.

## How each agent is driven

tri-agent doesn't scrape a terminal. Each CLI runs headless in its structured
mode, with JSON lines over stdin/stdout, and an adapter in `electron/agents/`
turns that into one common set of chat events:

| Agent    | Mode                                                                                   | Permission prompts                       | Resume            |
| -------- | -------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------- |
| claude   | `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio` | `can_use_tool` control requests  | `--resume <id>`   |
| opencode | `opencode acp` (Agent Client Protocol, JSON-RPC)                                       | `session/request_permission`             | `session/load`    |
| pi       | `pi --mode rpc`                                                                        | none (pi has no permission system); extension dialogs become cards | `--session <file>` |

## Conversation history

Every chat is saved to `<userData>/history/<id>.json` (the transcript plus the
agent's own session id). Opening a past chat from the sidebar shows the saved
transcript and restarts the agent resuming its own session, so it remembers
the conversation too.

## Signing in

The **sign in** button in a chat (also shown on sign-in errors) opens a
console window running the agent's own login flow with the agent's sandboxed
home: `claude auth login`, `opencode auth login`, or interactive `pi` where
you type `/login`. The next message you send restarts the agent so it picks up
the new credentials.

## Sandboxed home

Each agent runs with `HOME` / `USERPROFILE` pointed at
`<userData>/sandbox/<agent>/`, so its config, sessions and credentials stay
separate from your real home directory and from the other agents. Your
`.gitconfig` is copied in and `.ssh` is linked so git keeps working. This
means you sign in to each agent once inside tri-agent, separately from any
install you use in a normal terminal.

`<userData>` is Electron's per-user app data folder, `%APPDATA%\tri-agent`.

## Development

Requires Node 20+.

```bash
npm install
npm run dev        # Vite dev server + Electron with hot reload
npm run typecheck  # renderer and main-process TypeScript
npm test           # unit tests (vitest)
npm run build      # typecheck, bundle, and package with electron-builder
```

Packaged builds land in `release/` (NSIS installer and portable `.exe`).
tri-agent targets Windows only; `npm run dev` and the unit tests also run on
macOS/Linux for development, but no installers are built for them.

## Layout

```
build/
  installer.nsh    NSIS uninstall step that removes tri-agent's deps folder
shared/
  chat.ts          chat event/item types and the transcript reducer (main + renderer)
  deps.ts          dependency report types (main + renderer)
electron/
  main.ts          window, IPC handlers
  preload.ts       window.electronAPI bridge (contextIsolation on)
  agents/          runner (spawns the CLI with pipes) and one adapter per agent
  chat-session.ts  the open conversation: transcript, agent process, saving
  history.ts       conversation storage
  login.ts         sign-in console window
  agent-args.ts    cmd.exe quoting and line-splitting helpers (unit tested)
  packages.ts      agent ids, npm packages and commands
  deps.ts          finds system vs tri-agent copies of Node.js and the CLIs; private Node.js download
  installer.ts     installs a CLI into tri-agent's folder, sandbox env
src/
  App.tsx          launcher ↔ chat screens
  components/      Launcher, ChatView, ToolCard, Sidebar, TitleBar
  lib/markdown.ts  markdown → sanitized HTML with syntax highlighting
test/              vitest unit tests (adapters are tested with recorded protocol messages)
```

## CI and releases

`.github/workflows/build.yml` typechecks and tests on every push and pull
request, then builds the Windows installers. Pushing a tag like `v0.2.0` also
publishes a GitHub Release with them attached.
