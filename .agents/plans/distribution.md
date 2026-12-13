# Distribution and updates

> Status: Draft · Phase 4 · Updated: 2026-12-13

Plugins come from GitHub releases (D6). lewdev and its plugins are checked for updates on every
launch, in the background (D7). Everything installed is verified against a signature or a pinned
checksum, as `lewdev update` already does for the binary ([docs/updates.md](../../docs/updates.md)).

## Sources

```sh
lewdev plugin install tasks                       # official, resolved through the index
lewdev plugin install tasks@1.2.0                 # a pinned version
lewdev plugin install gh:someone/lewdev-thing     # any repo with releases
lewdev plugin link ../agent-auth/lewdev-plugin    # local, for development; never updated
lewdev plugin list | update [id] | rollback <id> | enable <id> | disable <id> | remove <id>
```

The same commands are on the Plugins page in the TUI and web, with a Browse list from the index.

## The official plugins repository

`harlew-dev/lewdev-plugins`, a Bun workspace:

```
plugins/agent-auth/   plugins/coding-agents/   plugins/tasks/   plugins/git/
packages/…            shared helpers, bundled into each plugin (never loaded separately)
```

- **One tag per plugin release:** `tasks-v1.2.0`. CI builds only that plugin, packs
  `tasks-1.2.0.tgz` (manifest, `dist/plugin.js`, `assets/`), and attaches it with `SHA256SUMS` and
  `SHA256SUMS.sig`.
- **The index.** After each release CI regenerates `index.json` and `index.json.sig` and publishes
  them to GitHub Pages (`https://harlew-dev.github.io/lewdev-plugins/index.json`). Pages isn't
  subject to the API rate limit, and one request covers every official plugin.

```json
{
  "generated": "2026-12-13T10:00:00.000Z",
  "plugins": [
    {
      "id": "tasks",
      "name": "Tasks",
      "description": "…",
      "versions": [
        {
          "version": "1.2.0",
          "apiVersion": 0,
          "engines": { "lewdev": ">=0.5.0 <1.0.0" },
          "url": "https://github.com/harlew-dev/lewdev-plugins/releases/download/tasks-v1.2.0/tasks-1.2.0.tgz",
          "sha256": "…",
          "published": "…"
        }
      ]
    }
  ]
}
```

- **Signing.** A separate Ed25519 key, `LEWDEV_PLUGINS_SIGNING_KEY`, signs the index and each
  plugin's `SHA256SUMS`. Its public key is pinned in the binary beside `RELEASE_PUBLIC_KEY_PEM`.
  Separate keys mean a leak in one repo's CI can't ship a lewdev binary. The signed index names
  versions, so an old release can't be passed off as new.

## Third-party repositories

- A repo with releases whose asset is named `lewdev-plugin.tgz`. lewdev uses the API's latest
  release with `If-None-Match`.
- **Signed:** if the release has `SHA256SUMS.sig` and the manifest names a `publicKey`, the key is
  pinned in the lockfile on first install (trust on first use). A later release signed by another
  key is refused, with a message.
- **Unsigned:** install needs `--allow-unsigned` and shows a warning. The archive's SHA-256 is pinned,
  and every update asks first.

## The lockfile

`<config-dir>/plugins.lock.json`, mode `0600`:

```json
{
  "version": 1,
  "plugins": {
    "tasks": {
      "source": "official",
      "version": "1.2.0",
      "previous": "1.1.4",
      "sha256": "…",
      "enabled": true,
      "updates": "auto"
    },
    "lewdev-thing": { "source": "gh:someone/lewdev-thing", "publicKey": "…", "…": "…" },
    "agent-auth": { "source": "link:/home/…/agent-auth/lewdev-plugin", "enabled": true }
  }
}
```

The previous version stays on disk, so `plugin rollback` needs no network.

## Checking on every launch

```
start ─┬─ render the UI at once from installed plugins (never wait on the network)
       └─ background:
            GET index.json (+ .sig)                 Pages, If-None-Match
            GET lewdev's latest SHA256SUMS (+ .sig) see below
            GET …/releases/latest per third-party   API, If-None-Match, at most hourly
          → compare with the lockfile → compatibility check → apply the update policy → toast
```

- **lewdev itself without the API.** `https://github.com/harlew-dev/lewdev/releases/latest/download/SHA256SUMS`
  redirects to the newest release's checksums, and their signature already covers the version. This
  replaces `api.github.com/…/releases/latest` and its 60-an-hour limit, and makes a check on every
  launch cheap. The existing 24-hour interval (`UPDATE_CHECK_INTERVAL_MS`) goes.
- **Cache:** ETags and the last results in `<config-dir>/update-cache.json`. A failed check is
  silent, with the error on the Plugins page.
- `LEWDEV_NO_UPDATE_CHECK=1` turns off all of it; `LEWDEV_NO_PLUGIN_UPDATES=1` only plugins.

### Policy

| Update                    | Default                                                                                                       | Setting                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Signed plugin, same major | Download, verify, stage; active on the next launch; toast "tasks updated to 1.2.1"                            | `updates: "auto" \| "notify" \| "off"` per plugin |
| Plugin, new major         | Notify; install from the Plugins page or `plugin update`                                                      |                                                   |
| Unsigned plugin           | Notify; install asks                                                                                          |                                                   |
| lewdev                    | Notify (today's toast and `↑` marker); `lewdev update` installs lewdev and compatible plugin updates together |                                                   |

Staged updates apply at the next start, never while a view of the plugin is open.

## Dependencies

- `install` resolves `requires` from the same source (official plugins from the index; a third-party
  plugin's requirements must be official or already installed), shows everything it will install in one
  prompt, and installs requirements first.
- `remove` and `disable` refuse to leave a dependent broken: "coding-agents requires agent-auth; disable
  it too?"
- Updates are resolved together: an update that would break a dependent's range waits until a compatible
  dependent exists, and the Plugins page says so.

## Compatibility

- **Before a plugin update:** its `engines.lewdev` must include the running lewdev and its
  `apiVersion` must be supported. If not: "tasks 2.0.0 needs lewdev 0.7 or later; run `lewdev update`."
- **Before a lewdev update:** every enabled plugin must accept the new version. If one doesn't, and a
  compatible version of it exists, both update together; if none exists, `lewdev update` says which
  plugin would be disabled and asks.
- **At load:** a plugin that fails its checks is disabled for the session, with the reason on the
  Plugins page, never a crash.

## Testing

- A fake GitHub (local HTTP server) serving an index, releases, redirects, 304s and 403 rate limits.
- Signature cases ported from `update.ts`'s tests: wrong key, tampered archive, replayed old index,
  version mismatch.
- Every test uses a temporary `XDG_CONFIG_HOME`.
