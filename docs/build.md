# Build

You need [Bun 1.4.5 or newer](https://bun.com/docs/installation).

```sh
bun install --frozen-lockfile
bun run build
```

Launch `./dist/lewdev` on Linux or macOS, or `.\dist\lewdev.exe` in PowerShell. The build is a standalone binary; it doesn't need Bun to run.

The binary includes the web UI. Plugins and the sandbox companion are built separately:

| Command                 | Builds                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `bun run build:plugins` | Each official plugin's `dist/plugin.js`; with `-- --package`, `dist/plugins/<id>-<version>.tgz` and `SHA256SUMS` too             |
| `bun run build:sandbox` | `dist/sandbox/lewdev-sandbox-linux-{amd64,arm64}` from `sandbox/` (needs Go). lewdev run from source installs these in sandboxes |

## Previewing the web UI

`bun apps/web/scripts/preview.ts` serves the web UI against a fake AerolVM with demo sandboxes; load plugins with `LEWDEV_PLUGIN_DIRS`. `bun apps/web/scripts/preview-local.ts` goes further: the official plugins from source, and a "sandbox" that is a temporary directory on your machine, where the real `lewdev-sandbox` runs a scripted agent in place of Claude Code. It seeds tasks, a git repository and two conversations. It runs commands as you, so use it only on a machine you're developing on.

## README screenshot

`bun run screenshot` renders the sandbox list with sample data (no network, no real config) and writes `dist/screenshot.html`. Capture it at 1200x630 with a device scale of 2 and save the result as `docs/screenshot.png`, for example with headless Chrome:

```sh
chrome --headless --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=1200,630 --screenshot=docs/screenshot.png "file://$PWD/dist/screenshot.html"
```
