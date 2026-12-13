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
- `--profile <name>` serves another saved profile.
- It checks for plugin updates when it starts, like the TUI.

Press Ctrl+C to stop it.
