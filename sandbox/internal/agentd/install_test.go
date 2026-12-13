package agentd

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAMissingAdapterIsInstalled(t *testing.T) {
	dir := t.TempDir()
	installDir := filepath.Join(dir, "acp")
	// A stand-in for npm, which "installs" the fake adapter into --prefix.
	npm := filepath.Join(dir, "npm")
	script := "#!/bin/sh\nmkdir -p \"$3/node_modules/.bin\" && ln -s " + os.Args[0] + " \"$3/node_modules/.bin/fake-adapter\"\n"
	if err := os.WriteFile(npm, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	f := newFixture(t, func(c *Config) {
		c.Adapters[AgentClaudeCode] = "fake-adapter"
		c.Packages = map[string]string{AgentClaudeCode: "@example/fake-adapter@1.0.0"}
		c.InstallDir = installDir
	})
	f.daemon.lookPath = func(name string) (string, error) {
		if name == "npm" {
			return npm, nil
		}
		return "", os.ErrNotExist
	}

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	events := f.waitFor(t, "cnv_1", finished(1))
	if events[len(events)-1]["stop_reason"] != "end_turn" {
		t.Errorf("the turn = %v", events)
	}
	if !executable(filepath.Join(installDir, "node_modules", ".bin", "fake-adapter")) {
		t.Error("the adapter wasn't installed")
	}
}

func TestAnAdapterThatCantBeInstalledFailsTheTurn(t *testing.T) {
	f := newFixture(t, func(c *Config) {
		c.Adapters[AgentClaudeCode] = "fake-adapter"
		c.Packages = map[string]string{AgentClaudeCode: "@example/fake-adapter@1.0.0"}
		c.InstallDir = filepath.Join(t.TempDir(), "acp")
	})
	f.daemon.lookPath = func(string) (string, error) { return "", os.ErrNotExist }

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	events := f.waitFor(t, "cnv_1", finished(1))
	if failure := events[len(events)-2]; failure["type"] != EventError || !strings.Contains(failure["text"].(string), "no npm") {
		t.Errorf("events = %v", events[len(events)-2:])
	}
}
