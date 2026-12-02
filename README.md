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

If an agent isn't on your `PATH`, the launcher offers to install it with
`npm install --global`.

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

## Models and usage

The model button in a chat lists the models the agent itself reports, so it
matches what that agent can use with its current sign-in: Claude's aliases
and pinned versions (from its `initialize` reply), every provider/model
opencode has configured (ACP session config options), and pi's available
models. Switching (Ctrl+M) applies from the next message without restarting
the chat. Where the model supports it, an effort / thinking level picker
sits underneath.

The usage pill shows the tightest limit. For Claude on a subscription that's
the plan's 5-hour and weekly limits (from `get_usage` and rate-limit events);
every agent also reports context-window fill and session cost where it can.

Click a chat's title, or double-click it in the sidebar, to rename it.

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
shared/
  chat.ts          chat event/item types and the transcript reducer (main + renderer)
electron/
  main.ts          window, IPC handlers
  preload.ts       window.electronAPI bridge (contextIsolation on)
  agents/          runner (spawns the CLI with pipes) and one adapter per agent
  chat-session.ts  the open conversation: transcript, agent process, saving
  history.ts       conversation storage
  login.ts         sign-in console window
  agent-args.ts    cmd.exe quoting and line-splitting helpers (unit tested)
  installer.ts     install detection, npm install, sandbox env
src/
  App.tsx          launcher ↔ chat screens
  components/      Launcher, ChatView, ToolCard, ModelPicker, UsageMeter, Sidebar, TitleBar
  lib/markdown.ts  markdown → sanitized HTML with syntax highlighting
test/              vitest unit tests (adapters are tested with recorded protocol messages)
```

## CI and releases

`.github/workflows/build.yml` typechecks and tests on every push and pull
request, then builds the Windows installers. Pushing a tag like `v0.2.0` also
publishes a GitHub Release with them attached.
