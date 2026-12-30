# Session2md

Session2md is a standalone Tauri desktop app for browsing local AI CLI conversations and exporting them as Markdown.

Session2md is based on the open-source [CC Switch](https://github.com/farion1231/cc-switch) project. It is maintained as a separate project, with a focused scope for browsing, managing, and exporting local sessions.

[简体中文](README_ZH.md) | [日本語](README_JA.md) | [Deutsch](README_DE.md)

## What it does

Session2md discovers sessions from these local tools:

- Codex
- Claude Code
- Gemini CLI
- Grok Build
- OpenCode
- OpenClaw
- Hermes
- Pi
- Step Code
- MiniMax Code
- DeepSeek Harness
- Kimi Code
- ZCode
- Qoder CLI
- WorkBuddy
- Qwen Work
- Antigravity CLI
- Cursor
- Kilo Code
- Cline
- Goose
- Zed
- MiMo Code
- DevEco Code
- Reasonix
- Continue
- Crush
- TeleAgent

For each discovered session you can:

- Browse the conversation and its table of contents.
- Search session IDs, titles, summaries, project directories, and source paths.
- Filter by provider and switch between a flat list or provider/project-directory groups.
- Copy the project directory, source path, or an available provider resume command.
- Export a single session as Markdown, or select multiple sessions or whole projects to save one Markdown file per session in a new folder.
- Delete supported sessions, including DevEco Code, MiMo Code, and DeepSeek Harness records, or select multiple sessions and whole directory groups. Read-only providers do not expose deletion.

## Data and safety

Session2md reads the providers' local session stores. It does not connect to CC Switch, run a proxy, upload session content, or start/resume a CLI session. A displayed resume command is only copied to the clipboard when requested.

Deletion is available only for providers marked as deletable in the app and is explicit and destructive. After confirmation, Session2md performs provider-specific cleanup in the selected local session file or database; DeepSeek Harness session-owned directories are removed after their stored session ID is verified. Deleted sessions cannot be recovered by the app, and the owning agent should be closed before deleting a potentially active session. Back up important data before using deletion. The app also stores its own language, theme, and directory-override settings separately. Use the native save dialog to choose the location and name of the Markdown file or the new batch export folder.

## Source directories

By default, Session2md follows each provider's normal local directory. Open **Settings → Advanced** to inspect or override the directory used for any provider, then refresh the session list. Overrides are useful for portable setups or alternate profiles. Codex also respects `CODEX_HOME`, Hermes respects `HERMES_HOME`, OpenCode respects `XDG_DATA_HOME`, and MiniMax Code respects `MINIMAX_DATA_DIR` and `MAVIS_DATA_DIR` when no override is configured.

## Download

Packaged builds for macOS, Linux, and Windows are published on the [Releases](https://github.com/cnctem/Session2md/releases) page.

## Development

Prerequisites: Node.js, pnpm, Rust, Cargo, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
pnpm install
pnpm dev
```

### Renderer in a browser

To use browser DevTools, run the renderer in a regular browser against a headless
Rust process that forwards `invoke`, events, and `Channel` over loopback HTTP/SSE.

```bash
# Terminal 1: backend (no window, listens on 127.0.0.1:32123)
pnpm dev:bridge

# Terminal 2: renderer (open http://localhost:3000)
pnpm dev:web
```

- `pnpm dev:web` is `vite --mode bridge`; it loads the browser IPC shim
  (`src/dev/bridge.ts`) that routes `invoke`/`listen`/`Channel` to
  `pnpm dev:bridge`. Plain `pnpm dev:renderer` has no shim and therefore no data.
- Override the ports with `SESSION2MD_BRIDGE_PORT` (backend) and
  `VITE_TAURI_BRIDGE_URL` (renderer).
- The bridge is compiled only under the `dev-bridge` feature, binds `127.0.0.1`
  only, and is not part of release builds. It can still read local session data,
  so do not leave it running on a shared machine.
- Native dialogs (Markdown export, directory pickers) still appear on the
  backend machine.

Run the relevant checks before submitting changes:

```bash
pnpm typecheck
pnpm format:check
pnpm test:unit
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
```

Build an installable bundle with:

```bash
pnpm tauri build
```

## Contributing

Bug reports and focused pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Origin and acknowledgments

Thank you to the CC Switch maintainers and all [CC Switch contributors](https://github.com/farion1231/cc-switch/graphs/contributors) for the original open-source Tauri architecture, provider integrations, and session-browser foundations on which Session2md builds. We also welcome contributions to the [Session2md repository](https://github.com/cnctem/Session2md).

Session2md's support for reading Agent session histories, including DeepSeek Harness, was implemented with reference to [Nwflower/dsh-chat-import](https://github.com/Nwflower/dsh-chat-import). We thank its authors and contributors.

## License

[MIT](LICENSE) © Jason Young
