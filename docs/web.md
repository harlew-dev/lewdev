# Web UI

`lewdev serve` serves a web UI with the same sandboxes, terminals and plugin tabs as the TUI. It comes with the lewdev binary; there's nothing else to install.

```sh
lewdev serve            # http://127.0.0.1:7317
lewdev serve --open     # and open it in your browser
lewdev serve --port 0   # any free port
```

It prints a login link like `http://127.0.0.1:7317/?token=…`. Opening it signs that browser in until `lewdev serve` stops: the token is swapped for a cookie and dropped from the address bar. The link works until the server stops, and each `lewdev serve` makes a new one. Anyone with the link can use lewdev as you until then, so don't share it.

- It only listens on this machine (`127.0.0.1`, `localhost` or `::1`). Other addresses are refused for now.
- Requests for another host name, or from another site, are refused, so other websites open in your browser can't reach it.
- `--profile <name>` starts on another saved profile.
- The menu at the top of the sidebar shows the profile in use. From it you can switch to another saved profile, open Profile settings (the server, the account the token signs in as, and Delete profile), or add a new profile: lewdev checks its API URL and token before saving it. Switching makes that profile the one lewdev starts with next, like switching in the TUI, and reloads the page. While `SB_API_URL` or `SB_API_TOKEN` is set, profiles can't be switched or added.
- It checks for plugin updates when it starts, like the TUI.

Press Ctrl+C to stop it.
