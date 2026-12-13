package agentd

import "testing"

// TestDaemon exposes the fixture, a daemon whose adapters are the scripted
// fake, to the tests of the packages built on the daemon (channel_test.go),
// which run in this package's test binary for the fake adapter.
type TestDaemon struct{ f *fixture }

func StartTestDaemon(t *testing.T, change func(*Config)) *TestDaemon {
	return &TestDaemon{f: newFixture(t, change)}
}

func (d *TestDaemon) Config() Config { return d.f.config }

func (d *TestDaemon) Prompt(t *testing.T, conversation, text string) Response {
	return d.f.prompt(t, AgentClaudeCode, conversation, text, nil)
}

// WaitForFinished waits for the turn's finished event and returns the log
// up to it.
func (d *TestDaemon) WaitForFinished(t *testing.T, conversation string, turn int) []map[string]any {
	return d.f.waitFor(t, conversation, finished(turn))
}

func (d *TestDaemon) Events(t *testing.T, conversation string) []map[string]any {
	return d.f.events(t, conversation)
}

func (d *TestDaemon) FakeRequests(t *testing.T, method string) []map[string]any {
	return d.f.fakeRequests(t, method)
}
