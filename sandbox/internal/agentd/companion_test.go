package agentd

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/harlew-dev/lewdev/sandbox/internal/prepare"
)

// What lewdev-sandbox adds to legacy's agentd: lewdev's MCP server in each
// session, prepared agents, OpenCode and the lock.

func TestSessionsGetLewdevsMCPServerWhileThereAreTools(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))
	if servers := f.fakeRequests(t, "session/new")[0]["mcpServers"].([]any); len(servers) != 0 {
		t.Errorf("without tools, mcpServers = %v", servers)
	}

	os.WriteFile(f.config.ToolsFile, []byte(`{"tools":[]}`), 0o600)
	f.prompt(t, AgentCodex, "cnv_2", "hello", nil)
	f.waitFor(t, "cnv_2", finished(1))

	sessions := f.fakeRequests(t, "session/new")
	servers := sessions[len(sessions)-1]["mcpServers"].([]any)
	if len(servers) != 1 {
		t.Fatalf("mcpServers = %v", servers)
	}
	self, _ := os.Executable()
	want := map[string]any{
		"name":    "lewdev",
		"command": self,
		"args":    []any{"mcp"},
		"env":     []any{map[string]any{"name": "LEWDEV_CONVERSATION", "value": "cnv_2"}, map[string]any{"name": "LEWDEV_AGENT", "value": AgentCodex}},
	}
	if got, _ := json.Marshal(servers[0]); string(got) != string(mustMarshal(want)) {
		t.Errorf("mcpServers[0] = %s, want %s", got, mustMarshal(want))
	}
}

// writeStatus records an agent as prepared.
func writeStatus(t *testing.T, dir string, status prepare.Status) {
	t.Helper()
	os.MkdirAll(dir, 0o700)
	if err := os.WriteFile(filepath.Join(dir, status.Agent+".json"), mustMarshal(status), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestAPreparedAgentRunsWhatPrepareInstalled(t *testing.T) {
	dir := t.TempDir()
	cli := filepath.Join(dir, "agents", "claude-code", "2.1.0", "node_modules", ".bin", "claude")
	node := filepath.Join(dir, "node-22.11.0", "bin", "node")
	for _, path := range []string{cli, node} {
		os.MkdirAll(filepath.Dir(path), 0o755)
		os.WriteFile(path, []byte("#!/bin/sh\n"), 0o755)
	}
	f := newFixture(t, func(c *Config) {
		// Nothing but prepare's would be found.
		c.Adapters[AgentClaudeCode] = "claude-agent-acp"
		c.Adapters[AgentCodex] = "codex-acp"
	})
	f.daemon.lookPath = func(string) (string, error) { return "", os.ErrNotExist }
	writeStatus(t, f.config.PrepareDir, prepare.Status{Agent: AgentClaudeCode, State: prepare.StateReady, NodeBin: node, CLIBin: cli, AdapterBin: os.Args[0]})
	writeStatus(t, f.config.PrepareDir, prepare.Status{Agent: AgentCodex, State: prepare.StateReady, NodeBin: node, CLIBin: cli, AdapterBin: os.Args[0]})

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	if end := f.waitFor(t, "cnv_1", finished(1)); end[len(end)-1]["stop_reason"] != "end_turn" {
		t.Fatalf("the turn = %v", end)
	}
	env := f.fakeRequests(t, "env")[0]
	if env["claude"] != cli || !strings.HasPrefix(env["path"].(string), filepath.Dir(node)+":") {
		t.Errorf("the adapter's env = %v", env)
	}

	// Codex's adapter runs lewdev-sandbox as its codex, which runs the
	// prepared one.
	f.prompt(t, AgentCodex, "cnv_2", "hello", nil)
	f.waitFor(t, "cnv_2", finished(1))
	env = f.fakeRequests(t, "env")[1]
	if env["codex"] != cli || env["codex_path"] == cli {
		t.Errorf("codex's env = %v", env)
	}

	// A prepare that failed is no prepare: legacy's search applies.
	writeStatus(t, f.config.PrepareDir, prepare.Status{Agent: AgentClaudeCode, State: prepare.StateFailed, AdapterBin: os.Args[0]})
	f.prompt(t, AgentClaudeCode, "cnv_3", "hello", nil)
	events := f.waitFor(t, "cnv_3", finished(1))
	if failure := events[len(events)-2]; failure["type"] != EventError || !strings.Contains(failure["text"].(string), "isn't installed") {
		t.Errorf("events = %v", events[len(events)-2:])
	}
}

func TestOpenCodeRunsItsCLIAsItsAdapter(t *testing.T) {
	dir := t.TempDir()
	cli := filepath.Join(dir, "bin", "opencode")
	os.MkdirAll(filepath.Dir(cli), 0o755)
	if err := os.Symlink(os.Args[0], cli); err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, func(c *Config) { c.Adapters[AgentOpenCode] = "opencode acp" })
	writeStatus(t, f.config.PrepareDir, prepare.Status{Agent: AgentOpenCode, State: prepare.StateReady, CLIBin: cli})

	if args, _ := f.daemon.adapterCommand(AgentOpenCode); len(args) != 2 || args[0] != cli || args[1] != "acp" {
		t.Errorf("adapter = %v", args)
	}
	response := f.prompt(t, AgentOpenCode, "cnv_1", "hello", nil)
	if !response.OK || response.Conversation.Mode != ModeDefault {
		t.Fatalf("prompt = %+v", response)
	}
	if end := f.waitFor(t, "cnv_1", finished(1)); end[len(end)-1]["stop_reason"] != "end_turn" {
		t.Errorf("the turn = %v", end)
	}
	if refused := f.prompt(t, AgentOpenCode, "cnv_2", "hello", func(r *Request) { r.Mode = ModeBypass }); refused.OK || refused.Error.Code != CodeUnsupportedMode {
		t.Errorf("a mode OpenCode lacks = %+v", refused)
	}
}

func TestThePrepareCommandInstallsAndAnswersWithTheStatus(t *testing.T) {
	bin := t.TempDir()
	npm := "#!/bin/sh\nfor a; do last=$a; done\nprefix=$3\npkg=${last%@*}\nmkdir -p $prefix/node_modules/.bin\nln -s " + os.Args[0] + " $prefix/node_modules/.bin/${pkg##*/}\n"
	os.WriteFile(filepath.Join(bin, "npm"), []byte(npm), 0o755)
	// A node of its own, so npm is the one beside it.
	os.WriteFile(filepath.Join(bin, "node"), []byte("#!/bin/sh\necho v22.0.0\n"), 0o755)
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	f := newFixture(t, func(c *Config) { c.Adapters[AgentClaudeCode] = "claude-agent-acp" })
	f.daemon.lookPath = func(string) (string, error) { return "", os.ErrNotExist }

	response := f.call(t, Request{Command: CommandPrepare, Spec: &prepare.Spec{
		Agent:   AgentClaudeCode,
		CLI:     &prepare.Package{Package: "@anthropic-ai/claude", Version: "2.1.0", Bin: "claude"},
		Adapter: &prepare.Package{Package: "@agentclientprotocol/claude-agent-acp", Version: "0.94.0", Bin: "claude-agent-acp"},
	}})
	if !response.OK || response.Prepare == nil || response.Prepare.State != prepare.StateReady {
		t.Fatalf("prepare = %+v %+v", response, response.Error)
	}
	if want := filepath.Join(f.config.LibDir, "acp", "agentclientprotocol-claude-agent-acp", "0.94.0", "node_modules", ".bin", "claude-agent-acp"); response.Prepare.AdapterBin != want {
		t.Errorf("adapter_bin = %s", response.Prepare.AdapterBin)
	}

	// The prepared adapter runs the agent.
	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	if end := f.waitFor(t, "cnv_1", finished(1)); end[len(end)-1]["stop_reason"] != "end_turn" {
		t.Errorf("the turn = %v", end)
	}

	if refused := f.call(t, Request{Command: CommandPrepare, Spec: &prepare.Spec{Agent: "../x"}}); refused.OK || refused.Error.Code != CodePrepareFailed || refused.Prepare.State != prepare.StateFailed {
		t.Errorf("a bad spec = %+v", refused)
	}
}

func TestASecondDaemonOnTheLockLeaves(t *testing.T) {
	f := newFixture(t, nil)

	config := f.config
	config.Socket = filepath.Join(t.TempDir(), "other.sock")
	second, err := NewDaemon(config, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	if err := second.Serve(context.Background()); !errors.Is(err, ErrAlreadyRunning) {
		t.Errorf("Serve = %v, want ErrAlreadyRunning", err)
	}
	if _, err := os.Stat(config.Socket); !os.IsNotExist(err) {
		t.Errorf("the second daemon listened: %v", err)
	}
}

func TestAToolCallWithoutAChannelIsNotConnected(t *testing.T) {
	f := newFixture(t, nil)

	response := f.call(t, Request{Command: CommandToolCall, Tool: "task_create", Input: json.RawMessage(`{}`)})
	if response.OK || response.Error.Code != CodeNotConnected {
		t.Errorf("response = %+v", response)
	}
}
