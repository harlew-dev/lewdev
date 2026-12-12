# Scriptable CLI

`lewdev` opens the TUI when run without arguments. It also has subcommands for scripts and for
power users who work from a shell.

Every command uses the same configuration as the TUI: `SB_API_URL` and `SB_API_TOKEN` override
fields from `$XDG_CONFIG_HOME/lewdev/config.json` (or `~/.config/lewdev/config.json`). If lewdev is
not configured, commands print the same message as the TUI's `ssh-proxy` endpoint.

## Choosing a sandbox

`<sandbox>` is matched by exact ID first, then by exact name. Names are not required to be unique,
so a name shared by several sandboxes is an error that lists their IDs. Use the ID in that case.

```sh
lewdev ls                 # aligned table: name, ID, status, image, created
lewdev ls --json          # JSON array of lewdev's SandboxInfo objects
lewdev start web
lewdev stop sb-0123456789abcdef
```

`ls --json` prints only lewdev's own sandbox fields; it never includes the API token or private
keys.

## Deleting a sandbox

`lewdev delete` destroys the sandbox and performs the same local cleanup as the TUI: it removes the
sandbox's block from lewdev's `ssh_config`, its direct SSH key and its `known_hosts` entry, plus its
saved gateway key.

```sh
lewdev delete web           # asks "Delete web (sb-...)? [y/N]" on a terminal
lewdev delete web --yes     # no prompt, for scripts
```

Without `--yes`, a non-interactive shell refuses to delete anything.

## SSH

```sh
lewdev ssh web
```

If direct SSH is configured for the sandbox, this runs the system `ssh` with lewdev's
`Host lewdev-<id>` alias. If `~/.ssh/config` does not include lewdev's config yet, it passes
lewdev's `ssh_config` with `-F` instead. When direct SSH is not configured, it falls back to the
gateway's session-only SSH on port 2220 using the saved gateway key and lewdev's private
`known_hosts`.

If neither is available, the command asks you to choose "Set up SSH" in the TUI.

`lewdev ssh` inherits the terminal and exits with ssh's exit code.

## VS Code

```sh
lewdev code web
lewdev code web /root/app
```

`code` requires direct SSH to be set up and lewdev's config included from `~/.ssh/config`. It opens
the same `vscode://vscode-remote/ssh-remote+lewdev-<id>/<path>` URL as the TUI's "Open in VS Code",
using the `code` command when it is on `PATH`, and defaults to `/root`. Relative paths resolve
inside `/root`.

## Running commands

```sh
lewdev exec web -- uname -a
lewdev exec web -- ls -la /root
lewdev exec web -- sh -c 'apt-get update && apt-get install -y curl'
```

`exec` streams stdout and stderr live through the AerolVM exec stream and exits with the remote
exit code. Each argument after `--` is quoted for the sandbox's shell, so arguments with spaces
survive; use `sh -c '…'` when you need shell syntax such as pipes or `&&`.

## Forwarding ports to this computer

```sh
lewdev forward web 3000          # sandbox port 3000 → localhost:3000
lewdev forward web 80:8000       # sandbox port 80   → localhost:8000
lewdev forward web 5432 --bind lan
lewdev forward ls
lewdev forward stop 8000
lewdev forward stop --all
```

`forward` makes a port inside the sandbox reachable on this computer without exposing it on the
AerolVM gateway. It runs the system `ssh -N -L` over the sandbox's direct SSH connection, so direct
SSH must be set up first ("Set up SSH" in the TUI). With private SSH, the traffic goes through the
same authenticated AerolVM API stream as `lewdev ssh`.

The first number is the sandbox port and the second is the local port. Without a local port,
lewdev uses the sandbox port if it is free, or the next free port above it. On macOS and Linux,
sandbox ports below 1024 map to 8000 and above (80 → 8080), because binding them locally needs
root.

By default the forward listens on `127.0.0.1`, so only programs on this computer can connect.
`--bind lan` listens on every interface (`0.0.0.0`) so phones and other devices on your network
can reach it; nothing asks them to log in, so lewdev prints a warning.

Forwards keep running in the background after the command or the TUI exits. lewdev records them
in `forwards.json` next to its config (owner-only), and the TUI shows a "⇄ N ports forwarded" line
at the bottom while any are running. `forward ls` lists them (`--json` for scripts), and a forward
whose `ssh` has exited, for example because the sandbox stopped, drops off the list on its own.
`forward stop <local-port>` ends one; deleting a sandbox stops its forwards.

In the TUI, choose **Open port → Protocol → Local (this computer)**. Running forwards appear under
the sandbox's **Ports** page, where `x` stops the selected one.

## Exit codes

Commands exit with `0` on success and non-zero on failure. `ssh` and `exec` pass through the remote
exit code. Errors go to stderr, so stdout can be piped when using `ls --json` or `exec`.
