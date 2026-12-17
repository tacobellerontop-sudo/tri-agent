# tri-agent

A small Windows desktop app for CLI coding agents. Pick an agent, a model and a
project folder, and chat with it in a proper chat UI: streamed, rendered
markdown, collapsible tool-call cards with diffs, approve/deny buttons for
permission prompts, and a sidebar with your past conversations.

Supported agents:

| Agent    | npm package                       | Command    |
| -------- | --------------------------------- | ---------- |
| claude   | `@anthropic-ai/claude-code`       | `claude`   |
| opencode | `opencode-ai`                     | `opencode` |
| pi       | `@earendil-works/pi-coding-agent` | `pi`       |

pi used to ship as `@mariozechner/pi-coding-agent`, which is deprecated and
stopped at 0.73. If the `pi` tri-agent finds is that old package, the
launcher says so and offers **update**, which installs the new package into
tri-agent's folder (removing the old one there first).

tri-agent uses agents you already have, and can install private copies of
the ones you don't. See [Dependencies](#dependencies).

## Dependencies

tri-agent's dependencies are the agent CLIs and the developer tools the agents
use: **Node.js + npm**, **Git**, **Python** and **Rust**. Each one can come
from one of two places, and the launcher shows which is in use and lets you
switch (the agent's "source" toggle, and "manage tools" for the rest):

- **this pc**: an install tri-agent found on your machine. It looks on `PATH`
  and in each tool's usual install folders: `~\.local\bin` (Claude Code's
  native installer), `~\.opencode\bin`, npm's global folder, scoop, pnpm,
  Volta, bun, `Program Files\nodejs`, nvm-windows, `Program Files\Git`,
  `Programs\Python\Python3*`, `~\.cargo\bin`. Each candidate is run with
  `--version` to make sure it works (the Microsoft Store `python.exe` stub is
  skipped, and Node.js must be 18+).
- **tri-agent copy**: a private install under `%LOCALAPPDATA%\tri-agent\deps`:

  | Folder | What | From |
  | --- | --- | --- |
  | `node\` | Node.js LTS with npm | nodejs.org zip, checked against `SHASUMS256.txt` |
  | `npm\`, `npm-cache\` | agent CLIs (`npm install --global --prefix deps\npm`) and npm's cache | npm |
  | `git\` | MinGit (Windows only) | git-for-windows GitHub release, checked against GitHub's sha256 digest |
  | `uv\`, `python\`, `uv-cache\`, `pip-cache\` | uv, and a CPython it installs | uv GitHub release + `.sha256` |
  | `rust\rustup\`, `rust\cargo\` | stable Rust (minimal profile), with `RUSTUP_HOME`/`CARGO_HOME` here | `rustup-init` from static.rust-lang.org + `.sha256` |

  Nothing is added to `PATH`, the registry, your global npm folder or your
  home folder. When an agent runs, tri-agent puts the chosen tools first on
  that process's `PATH` and points their caches and homes (`npm_config_cache`,
  `CARGO_HOME`, `RUSTUP_HOME`, `UV_*`, `PIP_CACHE_DIR`) at the deps folder, so
  what the agent installs with them stays there too.

By default tri-agent uses what it finds on the machine and falls back to its
own copy. Installing an agent when there's no usable Node.js fetches a private
Node.js first. Your picks are saved in `deps\settings.json`. Rust on Windows
also needs the Visual Studio C++ Build Tools for linking, which tri-agent
doesn't install.

### Git sign-in

Under **tools → git sign-in** you can sign the agents in to GitHub with a
token (the "create one" link opens GitHub's token page with `repo`,
`workflow` and `read:org` pre-ticked). tri-agent checks the token with
GitHub and stores it in `%APPDATA%\tri-agent\git\github.json`, encrypted
with Windows DPAPI via Electron's `safeStorage`.

Your git config and Windows Credential Manager are never touched. Each agent
process gets the sign-in through its environment only:

- `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` set the commit
  identity (your GitHub name and `id+login@users.noreply.github.com`) and a
  credential helper for `https://github.com`. The helper first clears the
  helpers from your system/global config, so Git Credential Manager is
  neither asked nor told to save the token, and then answers with the token.
- `GH_TOKEN`, so the GitHub CLI works too.

Other hosts keep using your normal git credentials. Signing out deletes the
file, and uninstalling removes it with the rest of tri-agent's data. Chats
that are already running keep the sign-in they started with.

### API keys and custom endpoints

Under **tools → api keys** you can give opencode and pi a provider API key
(Anthropic, OpenAI, Google Gemini, OpenRouter, OpenCode Zen, DeepSeek, xAI,
Groq, Mistral) instead of signing in through their own login, and add
**custom endpoints**: any OpenAI-compatible API, such as a gateway, LM Studio
(`http://localhost:1234/v1`), Ollama (`http://localhost:11434/v1`) or vLLM.
"fetch models" asks the endpoint for its model list (`GET <base>/models`).

Keys are stored in `%APPDATA%\tri-agent\keys\keys.json`, encrypted with
Windows DPAPI via `safeStorage`, and only reach an agent through its
environment when a chat starts:

- Provider keys use each CLI's own variable (`OPENROUTER_API_KEY`,
  `GEMINI_API_KEY` for pi and `GOOGLE_GENERATIVE_AI_API_KEY` for opencode,
  and so on). The Anthropic key goes to Claude Code only if you tick
  "use for claude too", since that bills the API instead of your subscription.
- A custom endpoint becomes a provider (`<id>/<model>` in the model picker):
  for opencode through `OPENCODE_CONFIG_CONTENT`, for pi in `models.json` in
  pi's sandboxed home. Both refer to the key as an environment variable
  (`TRIAGENT_KEY_<ID>`), so the key itself is never written to their files.

Chats that are already running keep the keys they started with.

### Uninstalling

The uninstaller removes `%LOCALAPPDATA%\tri-agent\deps` and
`%APPDATA%\tri-agent` (chat history and each agent's sandboxed home with its
sign-ins); see `build/installer.nsh`. It unlinks the sandboxes' `.ssh`
junctions first so your real keys are never touched, and does nothing during
auto-updates. Tools and CLIs it found on your machine are left alone. The
portable `.exe` has no uninstaller: delete those two folders by hand ("open
tri-agent's folder" under "manage tools" opens the first).

## Online (claude only)

Under **runs on**, pick **online** instead of **this pc** to run Claude in
Anthropic's cloud ([Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web))
rather than on your PC. tri-agent opens claude.ai/code in its own window: you
sign in to claude.ai there (Pro, Max, Team or Enterprise) and pick a GitHub
repository instead of a folder. Nothing needs to be installed locally, and the
session keeps running after you close the window.

It's claude.ai's own UI rather than tri-agent's chat view because the
`claude` CLI can start a cloud session (`claude --cloud`) and queue messages
into it, but has no way to read the replies back. opencode and pi have no
cloud of their own, so **online** is greyed out for them.

The window is light on memory:

- Nothing is created until you open it, and closing it ends its processes, so
  it then uses no memory.
- Minimized for a minute, its page is unloaded, and it reloads where you were
  when you bring it back.
- Site isolation is off, so claude.ai's cross-site frames share its process
  instead of getting 50-100 MB processes of their own. The renderers stay
  sandboxed, and the window only loads claude.ai and its sign-in pages.
- Analytics, ad and support-chat scripts (Google Tag Manager, Segment,
  Intercom...) are blocked in the window. Sign-in, payments and Cloudflare
  checks aren't.
- GPU acceleration, the back/forward cache, spellcheck and Chromium's spare
  renderer process are off.
- The title shows the memory in use: the claude.ai page, and the rest of
  tri-agent.

Links to anything other than claude.ai and its sign-in pages (Google, Apple,
GitHub) open in your normal browser. The claude.ai sign-in is kept in
tri-agent's own browser storage under `%APPDATA%\tri-agent\Partitions`,
which uninstalling removes.

## How each agent is driven

tri-agent doesn't scrape a terminal. Each CLI runs headless in its structured
mode, with JSON lines over stdin/stdout, and an adapter in `electron/agents/`
turns that into one common set of chat events:

| Agent    | Mode                                                                                   | Permission prompts                       | Resume            |
| -------- | -------------------------------------------------------------------------------------- | ---------------------------------------- | ----------------- |
| claude   | `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio` | `can_use_tool` control requests  | `--resume <id>`   |
| opencode | `opencode acp` (Agent Client Protocol, JSON-RPC)                                       | `session/request_permission`             | `session/load`    |
| pi       | `pi --mode rpc`                                                                        | none (pi has no permission system); extension dialogs become cards | `--session <file>` |

Making sure a turn never just hangs or ends with nothing shown:

- **opencode**: ACP sends nothing while opencode waits to retry a failed
  model call (rate limits, provider outages, dropped streams), and it keeps
  retrying with growing delays. So tri-agent starts it as
  `opencode acp --port <free port>` with a random `OPENCODE_SERVER_PASSWORD`,
  follows that local server's `/event` stream, and turns `session.status`
  retries into "opencode is retrying: …" notices.
- **pi**: a prompt ends on `agent_settled` (pi's "won't continue on its
  own"), so retries keep the chat busy, and each `auto_retry_start` shows a
  notice. Session instructions go in through `--append-system-prompt` with a
  file, not in the first message.
- **all agents**: a reply with nothing in it says so, and if an agent sends
  nothing for 2 minutes mid-turn (and isn't waiting on you), the chat says
  the model call may be stuck and that stop gives up.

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

Once an agent is signed in, the button shows the account instead: Claude's
email (or "API key" / the cloud provider), and for opencode and pi the
providers they hold credentials for. The **sign in** button in a chat (also shown on sign-in errors) opens a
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
# end to end with the real opencode and pi CLIs and a fake OpenAI-compatible
# endpoint (point it at a folder with both executables):
TRI_E2E_AGENTS_BIN=/path/to/node_modules/.bin npx vitest run test/e2e
npm run build      # typecheck, bundle, and package with electron-builder
```

Packaged builds land in `release/` (NSIS installer and portable `.exe`).
tri-agent targets Windows only; `npm run dev` and the unit tests also run on
macOS/Linux for development, but no installers are built for them.

## Layout

```
build/
  installer.nsh    NSIS uninstall step that removes tri-agent's deps folder safely
shared/
  chat.ts          chat event/item types and the transcript reducer (main + renderer)
  deps.ts          dependency report types (main + renderer)
  providers.ts     API key providers, env vars and endpoint configs per agent
electron/
  main.ts          window, IPC handlers
  preload.ts       window.electronAPI bridge (contextIsolation on)
  agents/          runner (spawns the CLI with pipes) and one adapter per agent
  chat-session.ts  the open conversation: transcript, agent process, saving
  history.ts       conversation storage
  login.ts         sign-in console window
  agent-args.ts    cmd.exe quoting and line-splitting helpers (unit tested)
  packages.ts      agent ids, npm packages and commands
  deps.ts          system vs tri-agent copies of tools and CLIs, settings, agent env
  tools.ts         Node.js, Git, Python, Rust: detection and private installs
  fetcher.ts       verified downloads, unpacking, running installers
  probe.ts         PATH lookups and version probes
  git-env.ts       env that signs an agent's git/gh in to GitHub (unit tested with real git)
  git-account.ts   GitHub token check and encrypted storage
  api-keys.ts      provider API keys and custom endpoints, encrypted storage
  pi-models.ts     keeps custom endpoints in pi's models.json
  installer.ts     installs a CLI into tri-agent's folder, sandbox env
src/
  App.tsx          launcher ↔ chat screens
  components/      Launcher, ChatView, ToolCard, ModelPicker, UsageMeter, Sidebar, TitleBar
  lib/markdown.ts  markdown → sanitized HTML with syntax highlighting
test/              vitest unit tests (adapters are tested with recorded protocol messages)
```

## Updates

Installed copies check this repo's GitHub Releases at startup and every 4
hours (electron-updater reads the release's `latest.yml`). A new version
downloads in the background, the title bar shows "restart to update", and it
also installs on the next quit. Updating keeps your tools, chats and
sign-ins. The portable `.exe` can't update itself: it shows "vX available"
and opens the release page.

## CI and releases

`.github/workflows/build.yml` typechecks and tests on every push and pull
request, then builds the Windows installers. Pushing a tag like `v0.2.0` also
publishes a GitHub Release with them attached, plus the `latest.yml` and
blockmap that in-app updates use. Bump `version` in `package.json` to match
the tag.
