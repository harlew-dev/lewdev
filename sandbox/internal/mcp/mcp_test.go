package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/tools"
)

// The MCP server with no daemon running: lewdev isn't connected. Online
// calls are tested against a real daemon in agentd's channel_test.go.

type client struct {
	in      *io.PipeWriter
	answers *bufio.Scanner
}

func newClient(t *testing.T) (*client, tools.Env) {
	t.Helper()
	home := t.TempDir()
	env := tools.Env{ToolsFile: filepath.Join(home, "tools.json"), Home: home, Socket: filepath.Join(home, "agentd.sock")}
	data := `{"tools":[
		{"name":"task_create","description":"Create a task.","inputSchema":{"type":"object","properties":{"title":{"type":"string"}}},"offline":"queue"},
		{"name":"tasks_assigned","offline":"cache","cacheFile":"tasks/assigned.json"},
		{"name":"deploy","inputSchema":{"type":"object"},"offline":"fail"},
		{"name":"no_mode","inputSchema":{"type":"object"}}]}`
	if err := os.WriteFile(env.ToolsFile, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}

	inRead, inWrite := io.Pipe()
	outRead, outWrite := io.Pipe()
	server := &Server{Env: env, Caller: tools.Caller{Conversation: "cnv_1", Agent: "claude-code"}, Version: "1.2.3"}
	go func() {
		server.Serve(context.Background(), inRead, outWrite)
		outWrite.Close()
	}()
	t.Cleanup(func() { inWrite.Close() })

	return &client{in: inWrite, answers: bufio.NewScanner(outRead)}, env
}

func (c *client) send(t *testing.T, raw string) {
	t.Helper()
	if _, err := c.in.Write([]byte(raw + "\n")); err != nil {
		t.Fatal(err)
	}
}

func (c *client) answer(t *testing.T) map[string]any {
	t.Helper()
	done := make(chan map[string]any, 1)
	go func() {
		var answer map[string]any
		if c.answers.Scan() {
			json.Unmarshal(c.answers.Bytes(), &answer)
		}
		done <- answer
	}()
	select {
	case answer := <-done:
		return answer
	case <-time.After(5 * time.Second):
		t.Fatal("no answer")
		return nil
	}
}

func (c *client) call(t *testing.T, id int, method string, params any) map[string]any {
	t.Helper()
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	c.send(t, string(data))
	answer := c.answer(t)
	if answer["id"] != float64(id) || answer["jsonrpc"] != "2.0" {
		t.Fatalf("answer = %v", answer)
	}

	return answer
}

func callTool(t *testing.T, c *client, id int, name string, arguments any) (string, bool) {
	t.Helper()
	answer := c.call(t, id, "tools/call", map[string]any{"name": name, "arguments": arguments})
	result := answer["result"].(map[string]any)
	content := result["content"].([]any)
	if len(content) != 1 || content[0].(map[string]any)["type"] != "text" {
		t.Fatalf("content = %v", content)
	}
	isError, _ := result["isError"].(bool)

	return content[0].(map[string]any)["text"].(string), isError
}

func TestInitializeAndListTheTools(t *testing.T) {
	c, _ := newClient(t)

	result := c.call(t, 1, "initialize", map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{}})["result"].(map[string]any)
	if result["protocolVersion"] != "2025-06-18" {
		t.Errorf("protocolVersion = %v", result["protocolVersion"])
	}
	if _, ok := result["capabilities"].(map[string]any)["tools"].(map[string]any); !ok {
		t.Errorf("capabilities = %v", result["capabilities"])
	}
	if info := result["serverInfo"].(map[string]any); info["name"] != "lewdev" || info["version"] != "1.2.3" {
		t.Errorf("serverInfo = %v", info)
	}

	// A notification has no answer: the next answer is the ping's.
	c.send(t, `{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	if answer := c.call(t, 2, "ping", nil); answer["result"] == nil {
		t.Errorf("ping = %v", answer)
	}

	list := c.call(t, 3, "tools/list", map[string]any{})["result"].(map[string]any)["tools"].([]any)
	if len(list) != 4 {
		t.Fatalf("tools = %v", list)
	}
	first := list[0].(map[string]any)
	if first["name"] != "task_create" || first["description"] != "Create a task." || first["inputSchema"].(map[string]any)["type"] != "object" {
		t.Errorf("first tool = %v", first)
	}
	if _, has := first["offline"]; has {
		t.Errorf("the list shows lewdev's own settings: %v", first)
	}
	if schema := list[1].(map[string]any)["inputSchema"].(map[string]any); schema["type"] != "object" {
		t.Errorf("a tool without a schema gets %v", schema)
	}
}

func TestOfflineAQueueToolIsQueuedInTheOutbox(t *testing.T) {
	c, env := newClient(t)

	text, isError := callTool(t, c, 1, "task_create", map[string]any{"title": "Fix the flaky test"})
	if isError {
		t.Fatalf("error: %s", text)
	}
	var queued struct {
		Queued bool   `json:"queued"`
		ID     string `json:"id"`
	}
	if json.Unmarshal([]byte(text), &queued); !queued.Queued || len(queued.ID) != 26 {
		t.Fatalf("answer = %s", text)
	}

	entries, err := tools.Outbox(env.OutboxPath()).Read()
	if err != nil || len(entries) != 1 {
		t.Fatalf("outbox = %v, %v", entries, err)
	}
	entry := entries[0]
	if entry.ID != queued.ID || entry.Tool != "task_create" || string(entry.Input) != `{"title":"Fix the flaky test"}` || string(entry.Caller) != `{"conversation":"cnv_1","agent":"claude-code"}` || entry.At.IsZero() {
		t.Errorf("entry = %+v (input %s, caller %s)", entry, entry.Input, entry.Caller)
	}
}

func TestOfflineACacheToolAnswersFromTheCacheAndSaysItMayBeStale(t *testing.T) {
	c, env := newClient(t)

	if text, isError := callTool(t, c, 1, "tasks_assigned", map[string]any{}); !isError || !strings.Contains(text, "isn't connected") {
		t.Errorf("without a cache: %s (error %v)", text, isError)
	}

	path := filepath.Join(env.CacheDir(), "tasks", "assigned.json")
	os.MkdirAll(filepath.Dir(path), 0o700)
	os.WriteFile(path, []byte(`[{"id":"tsk_1","title":"Write the docs"}]`), 0o600)

	text, isError := callTool(t, c, 2, "tasks_assigned", map[string]any{})
	if isError {
		t.Fatalf("error: %s", text)
	}
	var answer struct {
		Cached   []map[string]any `json:"cached"`
		Stale    bool             `json:"stale"`
		Note     string           `json:"note"`
		CachedAt string           `json:"cached_at"`
	}
	if err := json.Unmarshal([]byte(text), &answer); err != nil || len(answer.Cached) != 1 || answer.Cached[0]["id"] != "tsk_1" || !answer.Stale || !strings.Contains(answer.Note, "out of date") || answer.CachedAt == "" {
		t.Errorf("answer = %s", text)
	}
}

func TestOfflineAFailToolFails(t *testing.T) {
	c, env := newClient(t)

	for i, name := range []string{"deploy", "no_mode"} {
		if text, isError := callTool(t, c, i+1, name, map[string]any{}); !isError || text != "lewdev isn't connected." {
			t.Errorf("%s: %s (error %v)", name, text, isError)
		}
	}
	if entries, _ := tools.Outbox(env.OutboxPath()).Read(); len(entries) != 0 {
		t.Errorf("a fail tool was queued: %v", entries)
	}
}

func TestUnknownToolsAndMethods(t *testing.T) {
	c, _ := newClient(t)

	if text, isError := callTool(t, c, 1, "nope", nil); !isError || !strings.Contains(text, `no tool "nope"`) {
		t.Errorf("unknown tool: %s (error %v)", text, isError)
	}
	if answer := c.call(t, 2, "resources/list", nil); answer["error"].(map[string]any)["code"] != float64(codeMethodNotFound) {
		t.Errorf("unknown method = %v", answer)
	}
	if answer := c.call(t, 3, "tools/call", map[string]any{}); answer["error"].(map[string]any)["code"] != float64(codeInvalidParams) {
		t.Errorf("no name = %v", answer)
	}
	c.send(t, "{not json")
	if answer := c.answer(t); answer["error"].(map[string]any)["code"] != float64(codeParseError) {
		t.Errorf("bad JSON = %v", answer)
	}
}
