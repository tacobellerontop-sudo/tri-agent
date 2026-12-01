# tri-agent

A small desktop harness for CLI coding agents. Pick an agent, a model and a
project folder, and tri-agent runs the agent in a real terminal (xterm.js +
node-pty) inside an Electron window.

Supported agents:

| Agent    | npm package                     | Command    |
| -------- | ------------------------------- | ---------- |
| claude   | `@anthropic-ai/claude-code`     | `claude`   |
| opencode | `opencode-ai`                   | `opencode` |
| pi       | `@mariozechner/pi-coding-agent` | `pi`       |

If an agent isn't on your `PATH`, the launcher offers to install it with
`npm install --global`.

## Sandboxed home

Each agent runs with `HOME` / `USERPROFILE` pointed at
`<userData>/sandbox/<agent>/`, so its config, sessions and credentials stay
separate from your real home directory and from the other agents. Your
`.gitconfig` is copied in and `.ssh` is linked so git keeps working. This
means you sign in to each agent once inside tri-agent, separately from any
install you use in a normal terminal.

`<userData>` is Electron's per-user app data folder, for example
`%APPDATA%\tri-agent` on Windows or `~/Library/Application Support/tri-agent`
on macOS.

## Development

Requires Node 20+.

```bash
npm install        # also rebuilds node-pty for Electron
npm run dev        # Vite dev server + Electron with hot reload
npm run typecheck  # renderer and main-process TypeScript
npm test           # unit tests (vitest)
npm run build      # typecheck, bundle, and package with electron-builder
```

Packaged builds land in `release/` (NSIS + portable on Windows, dmg on macOS,
AppImage on Linux).

## Layout

```
electron/
  main.ts          window, IPC handlers
  preload.ts       window.electronAPI bridge (contextIsolation on)
  agent-runner.ts  spawns the agent in a pty and streams it to the renderer
  agent-args.ts    command / argument helpers (unit tested)
  installer.ts     install detection, npm install, sandbox env
  shell-path.ts    picks up the login shell's PATH for GUI launches
src/
  App.tsx          launcher ↔ terminal screens
  components/      Launcher, Chat (terminal), TitleBar
test/              vitest unit tests for the main-process helpers
```

## CI and releases

`.github/workflows/build.yml` typechecks and tests on every push and pull
request, then builds installers for Windows, macOS and Linux. Pushing a tag
like `v0.2.0` also publishes a GitHub Release with the installers attached.
