// Command lewdev-sandbox is lewdev's companion in a sandbox, which the host
// installs when a feature needs it.
//
//	lewdev-sandbox version
//	    Prints the build's version.
//	lewdev-sandbox agentd serve
//	    The daemon, which runs agents' conversations over ACP. One runs at a
//	    time: a second exits 0.
//	lewdev-sandbox agentd call [JSON | --file PATH]
//	    Sends one command to the daemon and prints its answer. Exits 3 when
//	    the daemon isn't running.
//	lewdev-sandbox agentd events --conversation ID [--after N] [--follow]
//	    Prints a conversation's events after event N, one JSON object per
//	    line, following the log as it grows.
//	lewdev-sandbox channel
//	    The host's connection: newline-delimited JSON frames on stdin and
//	    stdout, relayed to and from the daemon.
//	lewdev-sandbox mcp
//	    An MCP server on stdio serving lewdev's agent tools.
//	lewdev-sandbox tools list
//	lewdev-sandbox tools call NAME [JSON]
//	    The agent tools, for people and scripts.
//	lewdev-sandbox prepare --spec JSON
//	    Makes sure an agent can run: Node, its CLI and its ACP adapter.
//
// Run with LEWDEV_AGENTD_CODEX set, as Codex's adapter runs it in codex's
// place, it runs that codex instead, adding turns' output schemas.
package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/agentd"
	"github.com/harlew-dev/lewdev/sandbox/internal/channel"
	"github.com/harlew-dev/lewdev/sandbox/internal/mcp"
	"github.com/harlew-dev/lewdev/sandbox/internal/prepare"
	"github.com/harlew-dev/lewdev/sandbox/internal/tools"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

// exitNotRunning is call's exit status when no daemon answers.
const exitNotRunning = 3

const usage = `usage: lewdev-sandbox <command>

  version
  agentd serve | call [JSON | --file PATH] | events --conversation ID [--after N] [--follow]
  channel
  mcp
  tools list | call NAME [JSON]
  prepare --spec JSON`

// errUsage is a command line that doesn't make sense.
var errUsage = errors.New(usage)

func main() {
	if codex := os.Getenv(agentd.CodexProxyEnv); codex != "" {
		os.Exit(agentd.RunCodexProxy(codex, os.Args[1:], os.Getenv(agentd.CodexOutputSchemaEnv)))
	}

	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, usage)
		return 2
	}

	var err error
	switch command, rest := args[0], args[1:]; command {
	case "version", "--version", "-v":
		fmt.Println(version)
	case "agentd":
		err = agentdCommand(rest)
	case "channel":
		err = channelCommand()
	case "mcp":
		err = mcpCommand()
	case "tools":
		err = toolsCommand(rest)
	case "prepare":
		err = prepareCommand(rest)
	case "help", "--help", "-h":
		fmt.Println(usage)
	default:
		err = fmt.Errorf("there's no command %q\n%s", command, usage)
	}

	switch {
	case err == nil:
		return 0
	case errors.Is(err, agentd.ErrNotRunning):
		fmt.Fprintln(os.Stderr, "lewdev-sandbox:", err)
		return exitNotRunning
	case errors.Is(err, errUsage):
		fmt.Fprintln(os.Stderr, err)
		return 2
	default:
		var exit exitError
		if errors.As(err, &exit) {
			return int(exit)
		}
		fmt.Fprintln(os.Stderr, "lewdev-sandbox:", err)
		return 1
	}
}

// exitError ends the program with a status, having said what it had to.
type exitError int

func (e exitError) Error() string { return fmt.Sprintf("exit %d", int(e)) }

func agentdCommand(args []string) error {
	if len(args) == 0 {
		return errUsage
	}
	switch args[0] {
	case "serve":
		return serve()
	case "call":
		return call(args[1:])
	case "events":
		return events(args[1:])
	default:
		return fmt.Errorf("there's no agentd command %q; they're serve, call and events", args[0])
	}
}

func serve() error {
	cfg, err := agentd.ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	cfg.Build = version

	var logOut io.Writer = os.Stderr
	home := agentd.Home(os.Getenv)
	if err := os.MkdirAll(home, 0o700); err == nil {
		if file, err := os.OpenFile(filepath.Join(home, "agentd.log"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600); err == nil {
			defer file.Close()
			logOut = io.MultiWriter(os.Stderr, file)
		}
	}
	logger := slog.New(slog.NewTextHandler(logOut, nil))

	daemon, err := agentd.NewDaemon(cfg, logger)
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	logger.Info("listening", "socket", cfg.Socket, "dir", cfg.Dir, "version", version)
	err = daemon.Serve(ctx)
	daemon.Shutdown()
	if errors.Is(err, agentd.ErrAlreadyRunning) {
		logger.Info("another lewdev-sandbox daemon is running; leaving it to that one")
		return nil
	}

	return err
}

func call(args []string) error {
	flags := flag.NewFlagSet("call", flag.ContinueOnError)
	encoded := flags.String("base64", "", "the command as base64-encoded JSON")
	file := flags.String("file", "", "a file holding the command as JSON")
	timeout := flags.Duration("timeout", 3*time.Minute, "how long to wait for the daemon's answer")
	if err := flags.Parse(args); err != nil {
		return err
	}

	var data []byte
	var err error
	switch {
	case *encoded != "":
		data, err = base64.StdEncoding.DecodeString(*encoded)
	case *file != "":
		data, err = os.ReadFile(*file)
	case flags.NArg() == 1:
		data = []byte(flags.Arg(0))
	default:
		return errors.New("call needs the command as JSON, --base64 or --file")
	}
	if err != nil {
		return err
	}

	var request agentd.Request
	if err := json.Unmarshal(data, &request); err != nil {
		return fmt.Errorf("reading the command: %w", err)
	}

	cfg, err := agentd.ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()

	response, err := agentd.Call(ctx, cfg.Socket, request)
	if err != nil {
		return err
	}

	return json.NewEncoder(os.Stdout).Encode(response)
}

func events(args []string) error {
	flags := flag.NewFlagSet("events", flag.ContinueOnError)
	conversation := flags.String("conversation", "", "the conversation's id")
	after := flags.Int64("after", 0, "print events after this one")
	turn := flags.Int("turn", 0, "print only this turn's events, and stop after it finishes")
	message := flags.String("message", "", "print only the events of this message's turn, waiting for it to start if it's queued, and stop after it finishes")
	follow := flags.Bool("follow", false, "wait for new events")
	idleExit := flags.Duration("idle-exit", 5*time.Minute, "when following, stop after this long without an event")
	openIdleExit := flags.Duration("open-idle-exit", time.Hour, "when following a turn that's still open, as one waiting on an approval, stop only after this long without an event")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *conversation == "" || filepath.Base(*conversation) != *conversation {
		return errors.New("events needs --conversation, a conversation's id")
	}

	cfg, err := agentd.ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	dir := filepath.Join(cfg.Dir, *conversation)
	return agentd.Follow(ctx, filepath.Join(dir, "events.jsonl"), agentd.FollowOptions{
		After:    *after,
		Turn:     *turn,
		Message:  *message,
		Follow:   *follow,
		IdleExit: *idleExit,
		StillOpen: func() bool {
			if *message != "" {
				return agentd.MessageOpen(dir, *message)
			}
			return *turn != 0 && agentd.TurnOpen(dir, *turn)
		},
		OpenIdleExit: *openIdleExit,
	}, os.Stdout)
}

func channelCommand() error {
	env := tools.EnvFromEnv(os.Getenv)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	return channel.Run(ctx, channel.Options{
		Socket: env.Socket,
		Outbox: env.OutboxPath(),
		Build:  agentd.EffectiveBuild(version),
		In:     os.Stdin,
		Out:    os.Stdout,
		Logger: slog.New(slog.NewTextHandler(os.Stderr, nil)),
	})
}

func mcpCommand() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	server := &mcp.Server{Env: tools.EnvFromEnv(os.Getenv), Caller: tools.CallerFromEnv(os.Getenv), Version: version}

	return server.Serve(ctx, os.Stdin, os.Stdout)
}

func toolsCommand(args []string) error {
	env := tools.EnvFromEnv(os.Getenv)
	if len(args) == 0 {
		return errUsage
	}

	switch args[0] {
	case "list":
		list, err := tools.Load(env.ToolsFile)
		if err != nil {
			return err
		}
		return printJSON(map[string]any{"tools": list})

	case "call":
		if len(args) < 2 || len(args) > 3 {
			return errUsage
		}
		input := json.RawMessage(`{}`)
		if len(args) == 3 {
			input = json.RawMessage(args[2])
		}
		result, err := tools.Call(context.Background(), env, args[1], input, tools.CallerFromEnv(os.Getenv))
		var toolErr *tools.ToolError
		if errors.As(err, &toolErr) {
			printJSON(map[string]any{"error": toolErr.Message})
			return exitError(1)
		}
		if err != nil {
			return err
		}
		return printJSON(result)

	default:
		return fmt.Errorf("there's no tools command %q; they're list and call", args[0])
	}
}

func prepareCommand(args []string) error {
	flags := flag.NewFlagSet("prepare", flag.ContinueOnError)
	specJSON := flags.String("spec", "", "what the agent needs, as JSON")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *specJSON == "" {
		return errors.New("prepare needs --spec")
	}
	var spec prepare.Spec
	if err := json.Unmarshal([]byte(*specJSON), &spec); err != nil {
		return fmt.Errorf("reading the spec: %w", err)
	}

	cfg, err := agentd.ConfigFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	status := prepare.Run(ctx, cfg.PrepareOptions(), spec)
	printJSON(status)
	if status.State != prepare.StateReady {
		return exitError(1)
	}

	return nil
}

func printJSON(v any) error {
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetEscapeHTML(false)

	return encoder.Encode(v)
}
