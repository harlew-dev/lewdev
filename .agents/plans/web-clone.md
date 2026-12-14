# The web UI as a clone of the TUI

> Status: In progress · Updated: 2026-12-14

Decided 2026-12-14: everything the TUI does, the web does too. Pages that are lists, details, forms
and confirmations move onto the view schema as **built-in views** in `packages/host`, beside the
Plugins page (`builtin.ts`). The TUI and the web both draw them through their view renderers, so each
page exists once. The TUI's hand-built screens for them, and their state in `apps/tui/src/app.tsx`,
are deleted as each group moves.

## What stays bespoke in both UIs

- The sandbox list and the sandbox overview (status, power, the page's tabs and actions).
- The terminal (OpenTUI PTY / xterm.js).
- The file browser.
- First-run setup (`connect`): the web is served only once a profile exists, so it shows a message.

## Built-in views

They live in `packages/host/src/core-views/`, one file per group, registered under the built-in
plugin id `lewdev`. They take a `CoreApi` (a `Pick` of `LewdevApi`) from the host, never the token.
Pure helpers that are UI-free today but sit in `apps/tui` (`create-form.ts`, `lifecycle-form.ts`,
`network-form.ts`, `resize-form.ts`, `domain-form.ts`, `port-options.ts`, `audit-view.ts`,
`account-view.ts`, parts of `format.ts`) move with them.

| Group     | Views                                                                         | Placement            |
| --------- | ----------------------------------------------------------------------------- | -------------------- |
| Snapshots | list, details, new snapshot, delete; "Create snapshot" from a sandbox         | home tab, pages      |
| Sandboxes | new sandbox (incl. from a snapshot), delete, resize, lifecycle                | pages, sandbox entry |
| Network   | ports, open/close port, custom domains (add, DNS, remove), usage, limits      | sandbox tabs, pages  |
| Sessions  | list, log, kill, new shell                                                    | sandbox tab, pages   |
| Account   | profiles, API tokens (create shows the secret once, revoke), quota, audit log | home tab, pages      |
| SSH       | settings, set up (private/public), keys, include line, trust/forget host keys | sandbox tab, pages   |

## Schema changes this needs

Added as each group needs them, in both renderers, with tests:

- **Conditional form fields (done):** `FormField.when` is a `FieldCondition` (every entry must match;
  an array value matches any of its values) or a list of them (any may hold). `fieldVisible` and
  `visibleFields` in `@lewdev/plugin-api` are what both renderers and required-field checks use.
- **Outcomes (done):** `ActionResult.openSandbox` opens a sandbox's page in place of the stack, and
  `ActionResult.home` returns to the Sandboxes list.
- **Events (done):** built-in views emit `lewdev.sandboxes.changed` and `lewdev.snapshots.changed`;
  the TUI refreshes its list and usage line on them.
- Others as found (a meter for quota and usage; a one-time secret display).

## Order

1. ✅ Infrastructure (`core-views`, `CoreApi`, schema additions), **Snapshots** and **New sandbox**.
2. Delete, resize, lifecycle.
3. **Network**: ports, domains, usage, limits.
4. **Sessions** and the audit log.
5. **Account**: profiles and API tokens.
6. **SSH**.
7. **Files** on the web (bespoke).

Each step keeps `bun run check` green, checks the web page in a browser against
`apps/web/scripts/preview-local.ts`, and is committed to `plugins-and-web-ui` (PR #2).
