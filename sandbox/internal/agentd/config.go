// Package agentd is lewdev-sandbox's daemon: it runs coding agents in a
// sandbox. It speaks the Agent Client Protocol (ACP) to each agent's adapter
// (claude-agent-acp, codex-acp, opencode acp), as the client, and turns what
// the agent does into lewdev's own events, which it appends, numbered, to a
// log per conversation on the sandbox's disk. Approvals and questions wait
// there until the host answers them.
//
// One daemon serves every conversation in its sandbox. The host reaches it
// through the same binary: `agentd call` sends one command to the daemon's
// Unix socket, `agentd events` prints a conversation's log from an event on,
// and `channel` attaches to the daemon for as long as the host is connected,
// carrying commands, events and agents' tool calls.
package agentd

import (
	"errors"
	"fmt"
	"path/filepath"
	"time"
)

// Version is sent to adapters as the client's version.
const Version = "1"

// Config is the daemon's settings, which the host may pass as environment
// variables when it starts the daemon.
type Config struct {
	// Dir holds each conversation's directory: its settings and its event
	// log. It's on the sandbox's disk, so it survives a stop.
	Dir string

	// Socket is the Unix socket the daemon listens on, and Lock the file
	// it holds locked while it runs, so a second daemon leaves.
	Socket string
	Lock   string

	// WorktreesDir holds the git worktrees conversations ask for, a folder
	// for each repository, named as its main checkout is, with one per
	// conversation in it, named by its id or the name it's given.
	WorktreesDir string

	// ReplyTimeout is how long an approval or question waits for an answer
	// before the conversation's default applies.
	ReplyTimeout time.Duration

	// AdapterIdle is how long an adapter is kept running after its last
	// turn, so the next prompt doesn't pay for starting it.
	AdapterIdle time.Duration

	// BackgroundIdle is how long an adapter is kept running after its last
	// activity while the agent has work in the background, which it will
	// report in a turn of its own.
	BackgroundIdle time.Duration

	// AgentTurnQuiet is how long a turn the agent started itself may go
	// without an update before it's taken as finished.
	AgentTurnQuiet time.Duration

	// Adapters are the commands that start each agent's adapter: a program
	// and its arguments, separated by spaces.
	Adapters map[string]string

	// Packages are the npm packages, pinned, that hold each agent's
	// adapter, installed into InstallDir the first time an adapter isn't
	// found and the agent hasn't been prepared. An empty one isn't
	// installed.
	Packages   map[string]string
	InstallDir string

	// LibDir holds what prepare installs: Node, agents' CLIs and adapters.
	// PrepareDir holds each agent's prepare status.
	LibDir     string
	PrepareDir string

	// EnvFile holds credentials as KEY=VALUE lines, which the host writes,
	// added to the environment of each adapter started. Without it, the
	// adapters get the login shell's environment alone.
	EnvFile string

	// ToolsFile lists lewdev's agent tools. While it exists, each session
	// is opened with lewdev-sandbox's MCP server, which serves them.
	ToolsFile string

	// ToolCallTimeout bounds how long a tool call waits for the host.
	ToolCallTimeout time.Duration

	// Build is lewdev-sandbox's version, which the channel's hello names.
	Build string
}

// Environment variables that change the defaults.
const (
	EnvHome            = "LEWDEV_HOME"
	EnvDir             = "LEWDEV_AGENTD_DIR"
	EnvSocket          = "LEWDEV_AGENTD_SOCKET"
	EnvLock            = "LEWDEV_AGENTD_LOCK"
	EnvWorktreesDir    = "LEWDEV_AGENTD_WORKTREES_DIR"
	EnvReplyTimeout    = "LEWDEV_AGENTD_REPLY_TIMEOUT"
	EnvAdapterIdle     = "LEWDEV_AGENTD_ADAPTER_IDLE"
	EnvBackgroundIdle  = "LEWDEV_AGENTD_BACKGROUND_IDLE"
	EnvAgentTurnQuiet  = "LEWDEV_AGENTD_AGENT_TURN_QUIET"
	EnvClaudeAdapter   = "LEWDEV_AGENTD_CLAUDE_CODE_ADAPTER"
	EnvCodexAdapter    = "LEWDEV_AGENTD_CODEX_ADAPTER"
	EnvOpenCodeAdapter = "LEWDEV_AGENTD_OPENCODE_ADAPTER"
	EnvClaudePackage   = "LEWDEV_AGENTD_CLAUDE_CODE_PACKAGE"
	EnvCodexPackage    = "LEWDEV_AGENTD_CODEX_PACKAGE"
	EnvInstallDir      = "LEWDEV_AGENTD_INSTALL_DIR"
	EnvLibDir          = "LEWDEV_LIB_DIR"
	EnvEnvFile         = "LEWDEV_ENV_FILE"
	EnvToolsFile       = "LEWDEV_TOOLS_FILE"
)

// Defaults for settings left out.
const (
	DefaultHome            = "/root/.lewdev"
	DefaultLibDir          = "/usr/local/lib/lewdev"
	DefaultEnvFile         = "/run/lewdev/env"
	DefaultReplyTimeout    = 10 * time.Minute
	DefaultAdapterIdle     = 10 * time.Minute
	DefaultBackgroundIdle  = 2 * time.Hour
	DefaultAgentTurnQuiet  = 2 * time.Minute
	DefaultToolCallTimeout = 60 * time.Second
	DefaultClaudePackage   = "@agentclientprotocol/claude-agent-acp@0.94.0"
	DefaultCodexPackage    = "@agentclientprotocol/codex-acp@2.2.2"
)

// Home is lewdev's directory in the sandbox: LEWDEV_HOME, or /root/.lewdev.
func Home(getenv func(string) string) string {
	return valueOr(getenv(EnvHome), DefaultHome)
}

// ToolsFile is the tool list's path: LEWDEV_TOOLS_FILE, or tools.json in
// lewdev's directory.
func ToolsFile(getenv func(string) string) string {
	return valueOr(getenv(EnvToolsFile), filepath.Join(Home(getenv), "tools.json"))
}

// ConfigFromEnv reads the daemon's settings through getenv, normally
// os.Getenv.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	var problems []error

	home := Home(getenv)
	libDir := valueOr(getenv(EnvLibDir), DefaultLibDir)
	cfg := Config{
		Dir:          valueOr(getenv(EnvDir), filepath.Join(home, "conversations")),
		Socket:       valueOr(getenv(EnvSocket), filepath.Join(home, "agentd.sock")),
		Lock:         valueOr(getenv(EnvLock), filepath.Join(home, "agentd.lock")),
		WorktreesDir: valueOr(getenv(EnvWorktreesDir), filepath.Join(home, "worktrees")),
		Adapters: map[string]string{
			AgentClaudeCode: valueOr(getenv(EnvClaudeAdapter), "claude-agent-acp"),
			AgentCodex:      valueOr(getenv(EnvCodexAdapter), "codex-acp"),
			AgentOpenCode:   valueOr(getenv(EnvOpenCodeAdapter), "opencode acp"),
		},
		Packages: map[string]string{
			AgentClaudeCode: valueOrUnset(getenv, EnvClaudePackage, DefaultClaudePackage),
			AgentCodex:      valueOrUnset(getenv, EnvCodexPackage, DefaultCodexPackage),
		},
		InstallDir:      valueOr(getenv(EnvInstallDir), filepath.Join(libDir, "acp")),
		LibDir:          libDir,
		PrepareDir:      filepath.Join(home, "prepare"),
		EnvFile:         valueOrUnset(getenv, EnvEnvFile, DefaultEnvFile),
		ToolsFile:       ToolsFile(getenv),
		ToolCallTimeout: DefaultToolCallTimeout,
	}
	for name, path := range map[string]string{EnvHome: home, EnvDir: cfg.Dir, EnvWorktreesDir: cfg.WorktreesDir, EnvLibDir: libDir} {
		if !filepath.IsAbs(path) {
			problems = append(problems, fmt.Errorf("%s must be an absolute path", name))
		}
	}
	cfg.WorktreesDir = filepath.Clean(cfg.WorktreesDir)

	durations := []struct {
		name     string
		target   *time.Duration
		fallback time.Duration
	}{
		{EnvReplyTimeout, &cfg.ReplyTimeout, DefaultReplyTimeout},
		{EnvAdapterIdle, &cfg.AdapterIdle, DefaultAdapterIdle},
		{EnvBackgroundIdle, &cfg.BackgroundIdle, DefaultBackgroundIdle},
		{EnvAgentTurnQuiet, &cfg.AgentTurnQuiet, DefaultAgentTurnQuiet},
	}
	for _, d := range durations {
		value := getenv(d.name)
		if value == "" {
			*d.target = d.fallback
			continue
		}
		parsed, err := time.ParseDuration(value)
		if err != nil || parsed <= 0 {
			problems = append(problems, fmt.Errorf("%s must be a positive duration, such as 10m", d.name))
			continue
		}
		*d.target = parsed
	}

	if len(problems) > 0 {
		return Config{}, errors.Join(problems...)
	}

	return cfg, nil
}

// valueOrUnset is the variable's value, its fallback when it isn't set, and
// empty when it's set to "none".
func valueOrUnset(getenv func(string) string, name, fallback string) string {
	value := getenv(name)
	if value == "none" {
		return ""
	}

	return valueOr(value, fallback)
}

func valueOr(value, fallback string) string {
	if value == "" {
		return fallback
	}

	return value
}
