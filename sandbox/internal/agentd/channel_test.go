package agentd_test

// The channel and the MCP server against a real daemon, whose adapters are
// the scripted fake. They're here, in agentd's test binary, for the fake.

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

	"github.com/harlew-dev/lewdev/sandbox/internal/agentd"
	"github.com/harlew-dev/lewdev/sandbox/internal/channel"
	"github.com/harlew-dev/lewdev/sandbox/internal/mcp"
	"github.com/harlew-dev/lewdev/sandbox/internal/tools"
)

// host drives a channel as the host does: frames down its stdin, frames up
// from its stdout.
type host struct {
	in     *io.PipeWriter
	frames chan map[string]any
	done   chan error
	cancel context.CancelFunc
}

func startChannel(t *testing.T, socket, outbox string) *host {
	t.Helper()

	inRead, inWrite := io.Pipe()
	outRead, outWrite := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	h := &host{in: inWrite, frames: make(chan map[string]any, 1000), done: make(chan error, 1), cancel: cancel}
	go func() {
		h.done <- channel.Run(ctx, channel.Options{Socket: socket, Outbox: outbox, Build: "test-build", In: inRead, Out: outWrite})
		outWrite.Close()
	}()
	go func() {
		scanner := bufio.NewScanner(outRead)
		scanner.Buffer(make([]byte, 0, 64<<10), 16<<20)
		for scanner.Scan() {
			var frame map[string]any
			if err := json.Unmarshal(scanner.Bytes(), &frame); err != nil {
				t.Errorf("the channel wrote a line that isn't a frame: %q", scanner.Text())
				continue
			}
			h.frames <- frame
		}
		close(h.frames)
	}()
	t.Cleanup(h.close)

	return h
}

func (h *host) close() {
	h.in.Close()
	h.cancel()
}

func (h *host) send(t *testing.T, frame any) {
	t.Helper()
	data, _ := json.Marshal(frame)
	if _, err := h.in.Write(append(data, '\n')); err != nil {
		t.Fatal(err)
	}
}

// expect returns the next frame of the type, dropping others before it.
func (h *host) expect(t *testing.T, frameType string) map[string]any {
	t.Helper()
	timeout := time.After(10 * time.Second)
	for {
		select {
		case frame, ok := <-h.frames:
			if !ok {
				t.Fatalf("the channel ended before a %s frame", frameType)
			}
			if frame["type"] == frameType {
				return frame
			}
		case <-timeout:
			t.Fatalf("no %s frame", frameType)
		}
	}
}

// eventsUntil gathers a conversation's events from events frames until one
// matches done.
func (h *host) eventsUntil(t *testing.T, conversation string, done func(map[string]any) bool) []map[string]any {
	t.Helper()
	var events []map[string]any
	for {
		frame := h.expect(t, agentd.FrameEvents)
		if frame["conversation"] != conversation {
			continue
		}
		// The whole frame, with any events after the one sought.
		found := false
		for _, raw := range frame["events"].([]any) {
			event := raw.(map[string]any)
			events = append(events, event)
			found = found || done(event)
		}
		if found {
			return events
		}
	}
}

func finishedTurn(turn int) func(map[string]any) bool {
	return func(event map[string]any) bool {
		return event["type"] == agentd.EventFinished && event["turn"] == float64(turn)
	}
}

func ids(events []map[string]any) []int64 {
	out := make([]int64, len(events))
	for i, event := range events {
		out[i] = int64(event["id"].(float64))
	}
	return out
}

func TestTheChannelWithoutADaemonSaysSoAndStillServesTheOutbox(t *testing.T) {
	dir := t.TempDir()
	outbox := filepath.Join(dir, "outbox.jsonl")
	if err := tools.Outbox(outbox).Append(tools.Entry{ID: "01JF0000000000000000000001", Tool: "task_create", Input: json.RawMessage(`{"title":"a"}`), Caller: json.RawMessage(`{"conversation":"cnv_1"}`), At: time.Now().UTC()}); err != nil {
		t.Fatal(err)
	}
	h := startChannel(t, filepath.Join(dir, "agentd.sock"), outbox)

	hello := h.expect(t, agentd.FrameHello)
	if hello["agentd"] != false || hello["build"] != "test-build" || len(hello["conversations"].([]any)) != 0 {
		t.Errorf("hello = %v", hello)
	}

	h.send(t, map[string]any{"type": "command", "id": "c1", "request": map[string]any{"command": "status"}})
	result := h.expect(t, agentd.FrameResult)
	response := result["response"].(map[string]any)
	if result["id"] != "c1" || response["ok"] != false || response["error"].(map[string]any)["code"] != agentd.CodeNotRunning {
		t.Errorf("result = %v", result)
	}

	h.send(t, map[string]any{"type": "ping"})
	h.expect(t, agentd.FramePong)

	h.send(t, map[string]any{"type": "dance"})
	if frame := h.expect(t, agentd.FrameError); !strings.Contains(frame["message"].(string), "dance") {
		t.Errorf("error = %v", frame)
	}
	h.in.Write([]byte("not json\n\n"))
	h.expect(t, agentd.FrameError)

	h.send(t, map[string]any{"type": "outbox.read"})
	entries := h.expect(t, channel.FrameOutbox)["entries"].([]any)
	if len(entries) != 1 || entries[0].(map[string]any)["tool"] != "task_create" || entries[0].(map[string]any)["input"].(map[string]any)["title"] != "a" {
		t.Fatalf("entries = %v", entries)
	}
	h.send(t, map[string]any{"type": "outbox.ack", "ids": []string{"01JF0000000000000000000001"}})
	h.send(t, map[string]any{"type": "outbox.read"})
	if entries := h.expect(t, channel.FrameOutbox)["entries"].([]any); len(entries) != 0 {
		t.Errorf("after the ack, entries = %v", entries)
	}

	// It never crashed, and ends when the host goes.
	h.in.Close()
	select {
	case err := <-h.done:
		if err != nil {
			t.Errorf("Run = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("the channel didn't end with its stdin")
	}
}

func TestTheChannelRelaysCommandsAndFollowsAConversation(t *testing.T) {
	d := agentd.StartTestDaemon(t, nil)
	d.Prompt(t, "cnv_1", "hello")
	d.WaitForFinished(t, "cnv_1", 1)

	h := startChannel(t, d.Config().Socket, filepath.Join(t.TempDir(), "outbox.jsonl"))
	hello := h.expect(t, agentd.FrameHello)
	conversations := hello["conversations"].([]any)
	if hello["agentd"] != true || hello["build"] != "test-build" || hello["agentd_build"] == "" || len(conversations) != 1 {
		t.Fatalf("hello = %v", hello)
	}
	c := conversations[0].(map[string]any)
	if c["id"] != "cnv_1" || c["events_through"].(float64) < 3 || c["state"] != agentd.StateIdle {
		t.Errorf("hello's conversation = %v", c)
	}
	through := int64(c["events_through"].(float64))

	// The backfill: what's after event 2.
	h.send(t, map[string]any{"type": "follow", "conversation": "cnv_1", "after": 2})
	backfill := h.eventsUntil(t, "cnv_1", func(event map[string]any) bool { return int64(event["id"].(float64)) == through })
	if got := ids(backfill); got[0] != 3 || got[len(got)-1] != through || int64(len(got)) != through-2 {
		t.Errorf("backfilled ids = %v, want 3 to %d", got, through)
	}

	// Then events as they're written, from a prompt sent down the channel.
	h.send(t, map[string]any{"type": "command", "id": "c1", "request": map[string]any{"command": "prompt", "conversation": "cnv_1", "message": "msg_two", "prompt": "hello"}})
	result := h.expect(t, agentd.FrameResult)
	if response := result["response"].(map[string]any); result["id"] != "c1" || response["ok"] != true || response["turn"] != float64(2) {
		t.Fatalf("result = %v", result)
	}
	live := h.eventsUntil(t, "cnv_1", finishedTurn(2))
	got := ids(live)
	for i, id := range got {
		if id != through+1+int64(i) {
			t.Fatalf("live ids = %v, want %d on without gaps or repeats", got, through+1)
		}
	}
	if live[0]["type"] != agentd.EventStarted || live[0]["message"] != "msg_two" {
		t.Errorf("first live event = %v", live[0])
	}
	// Events after the turn's end, such as its usage, come too.
	time.Sleep(200 * time.Millisecond)
	if last := int64(len(d.Events(t, "cnv_1"))); got[len(got)-1] < last {
		rest := h.eventsUntil(t, "cnv_1", func(event map[string]any) bool { return int64(event["id"].(float64)) == last })
		if rest[0]["id"].(float64) != float64(got[len(got)-1]+1) {
			t.Errorf("after the turn, ids = %v", ids(rest))
		}
	}

	// Unfollowed, a turn's events stay in the sandbox.
	h.send(t, map[string]any{"type": "unfollow", "conversation": "cnv_1"})
	h.send(t, map[string]any{"type": "ping"})
	h.expect(t, agentd.FramePong)
	h.send(t, map[string]any{"type": "command", "id": "c2", "request": map[string]any{"command": "prompt", "conversation": "cnv_1", "message": "msg_three", "prompt": "hello"}})
	h.expect(t, agentd.FrameResult)
	d.WaitForFinished(t, "cnv_1", 3)
	h.send(t, map[string]any{"type": "ping"})
	deadline := time.After(300 * time.Millisecond)
	for {
		select {
		case frame := <-h.frames:
			if frame["type"] == agentd.FrameEvents {
				t.Fatalf("events after unfollow: %v", frame)
			}
			continue
		case <-deadline:
		}
		break
	}
}

func TestTheChannelAttachesToADaemonStartedAfterIt(t *testing.T) {
	dir := t.TempDir()
	socket := filepath.Join(dir, "agentd.sock")
	h := startChannel(t, socket, filepath.Join(dir, "outbox.jsonl"))
	if hello := h.expect(t, agentd.FrameHello); hello["agentd"] != false {
		t.Fatalf("hello = %v", hello)
	}

	d := agentd.StartTestDaemon(t, func(c *agentd.Config) { c.Socket = socket })
	_ = d
	h.send(t, map[string]any{"type": "command", "id": "c1", "request": map[string]any{"command": "status"}})
	if response := h.expect(t, agentd.FrameResult)["response"].(map[string]any); response["ok"] != true {
		t.Errorf("response = %v", response)
	}
}

// mcpClient drives an MCP server as an agent does.
type mcpClient struct {
	in      *io.PipeWriter
	answers chan map[string]any
}

func startMCP(t *testing.T, env tools.Env, caller tools.Caller) *mcpClient {
	t.Helper()
	inRead, inWrite := io.Pipe()
	outRead, outWrite := io.Pipe()
	server := &mcp.Server{Env: env, Caller: caller, Version: "test-build"}
	go func() {
		server.Serve(context.Background(), inRead, outWrite)
		outWrite.Close()
	}()
	c := &mcpClient{in: inWrite, answers: make(chan map[string]any, 100)}
	go func() {
		scanner := bufio.NewScanner(outRead)
		for scanner.Scan() {
			var answer map[string]any
			json.Unmarshal(scanner.Bytes(), &answer)
			c.answers <- answer
		}
	}()
	t.Cleanup(func() { inWrite.Close() })

	return c
}

func (c *mcpClient) call(t *testing.T, id int, method string, params any) map[string]any {
	t.Helper()
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
	c.in.Write(append(data, '\n'))
	select {
	case answer := <-c.answers:
		if answer["id"] != float64(id) {
			t.Fatalf("answer = %v, want id %d", answer, id)
		}
		return answer
	case <-time.After(10 * time.Second):
		t.Fatalf("no answer to %s", method)
		return nil
	}
}

// toolText is a tools/call answer's text and whether it's an error.
func toolText(t *testing.T, answer map[string]any) (string, bool) {
	t.Helper()
	result, ok := answer["result"].(map[string]any)
	if !ok {
		t.Fatalf("answer = %v", answer)
	}
	content := result["content"].([]any)[0].(map[string]any)
	isError, _ := result["isError"].(bool)

	return content["text"].(string), isError
}

func writeTools(t *testing.T, path string) {
	t.Helper()
	data := `{"tools":[
		{"name":"task_create","description":"Create a task.","inputSchema":{"type":"object","properties":{"title":{"type":"string"}},"required":["title"]},"offline":"queue"},
		{"name":"tasks_assigned","inputSchema":{"type":"object"},"offline":"cache","cacheFile":"tasks/assigned.json"},
		{"name":"deploy","inputSchema":{"type":"object"},"offline":"fail"}]}`
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestAnAgentsToolCallGoesUpTheChannelAttachedLast(t *testing.T) {
	d := agentd.StartTestDaemon(t, nil)
	home := t.TempDir()
	env := tools.Env{ToolsFile: filepath.Join(home, "tools.json"), Home: home, Socket: d.Config().Socket}
	writeTools(t, env.ToolsFile)

	older := startChannel(t, env.Socket, env.OutboxPath())
	older.expect(t, agentd.FrameHello)
	newer := startChannel(t, env.Socket, env.OutboxPath())
	newer.expect(t, agentd.FrameHello)

	client := startMCP(t, env, tools.Caller{Conversation: "cnv_9", Agent: "claude-code"})
	initialized := client.call(t, 1, "initialize", map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test"}})
	if result := initialized["result"].(map[string]any); result["protocolVersion"] != mcp.ProtocolVersion || result["serverInfo"].(map[string]any)["name"] != "lewdev" {
		t.Errorf("initialize = %v", initialized)
	}

	answered := make(chan map[string]any, 1)
	go func() {
		answered <- client.call(t, 2, "tools/call", map[string]any{"name": "task_create", "arguments": map[string]any{"title": "Fix the flaky test"}})
	}()
	call := newer.expect(t, agentd.FrameToolCall)
	if call["tool"] != "task_create" || call["input"].(map[string]any)["title"] != "Fix the flaky test" || call["caller"].(map[string]any)["conversation"] != "cnv_9" || call["caller"].(map[string]any)["agent"] != "claude-code" || call["id"] == "" {
		t.Fatalf("tool.call = %v", call)
	}
	newer.send(t, map[string]any{"type": "tool.result", "id": call["id"], "ok": true, "result": map[string]any{"id": "tsk_1", "number": 7}})
	text, isError := toolText(t, <-answered)
	if isError || text != `{"id":"tsk_1","number":7}` {
		t.Errorf("the agent got %s (error %v)", text, isError)
	}

	// A refusal is the tool's error.
	go func() {
		answered <- client.call(t, 3, "tools/call", map[string]any{"name": "deploy", "arguments": map[string]any{}})
	}()
	call = newer.expect(t, agentd.FrameToolCall)
	newer.send(t, map[string]any{"type": "tool.result", "id": call["id"], "ok": false, "error": "Deploys need a person."})
	if text, isError := toolText(t, <-answered); !isError || text != "Deploys need a person." {
		t.Errorf("the agent got %s (error %v)", text, isError)
	}

	// With the newer channel gone, calls go to the older one.
	newer.close()
	time.Sleep(100 * time.Millisecond)
	go func() {
		answered <- client.call(t, 4, "tools/call", map[string]any{"name": "task_create", "arguments": map[string]any{"title": "Again"}})
	}()
	call = older.expect(t, agentd.FrameToolCall)
	older.send(t, map[string]any{"type": "tool.result", "id": call["id"], "ok": true, "result": "done"})
	if text, _ := toolText(t, <-answered); text != `"done"` {
		t.Errorf("the agent got %s", text)
	}

	// The same path serves people and scripts.
	result, err := tools.Call(context.Background(), env, "nope", nil, tools.Caller{})
	if err == nil || !strings.Contains(err.Error(), "no tool") {
		t.Errorf("an unknown tool = %s, %v", result, err)
	}
}

func TestWithTheDaemonButNoChannelAQueueToolGoesToTheOutbox(t *testing.T) {
	d := agentd.StartTestDaemon(t, nil)
	home := t.TempDir()
	env := tools.Env{ToolsFile: filepath.Join(home, "tools.json"), Home: home, Socket: d.Config().Socket}
	writeTools(t, env.ToolsFile)

	result, err := tools.Call(context.Background(), env, "task_create", json.RawMessage(`{"title":"Later"}`), tools.Caller{Conversation: "cnv_1", Agent: "codex"})
	if err != nil {
		t.Fatal(err)
	}
	var queued struct {
		Queued bool   `json:"queued"`
		ID     string `json:"id"`
	}
	if json.Unmarshal(result, &queued); !queued.Queued || len(queued.ID) != 26 {
		t.Fatalf("result = %s", result)
	}

	// The host takes it when it next connects.
	h := startChannel(t, env.Socket, env.OutboxPath())
	h.expect(t, agentd.FrameHello)
	h.send(t, map[string]any{"type": "outbox.read"})
	entries := h.expect(t, channel.FrameOutbox)["entries"].([]any)
	if len(entries) != 1 {
		t.Fatalf("entries = %v", entries)
	}
	entry := entries[0].(map[string]any)
	if entry["id"] != queued.ID || entry["tool"] != "task_create" || entry["caller"].(map[string]any)["agent"] != "codex" || entry["at"] == "" {
		t.Errorf("entry = %v", entry)
	}
	h.send(t, map[string]any{"type": "outbox.ack", "ids": []string{queued.ID}})
	h.send(t, map[string]any{"type": "outbox.read"})
	if entries := h.expect(t, channel.FrameOutbox)["entries"].([]any); len(entries) != 0 {
		t.Errorf("after the ack, entries = %v", entries)
	}
}
