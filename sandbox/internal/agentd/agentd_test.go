package agentd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// fixture is a daemon whose adapters are the fake adapter, serving a socket
// in a temporary directory.
type fixture struct {
	daemon  *Daemon
	config  Config
	fakeLog string
}

func newFixture(t *testing.T, change func(*Config)) *fixture {
	t.Helper()

	dir := t.TempDir()
	fakeLog := filepath.Join(dir, "fake.jsonl")
	t.Setenv(fakeAdapterEnv, "1")
	t.Setenv(fakeLogEnv, fakeLog)

	config := Config{
		Dir:            filepath.Join(dir, "agents"),
		Socket:         filepath.Join(dir, "agentd.sock"),
		ReplyTimeout:   time.Minute,
		AdapterIdle:    time.Minute,
		BackgroundIdle: time.Minute,
		AgentTurnQuiet: 5 * time.Second,
		Adapters:       map[string]string{AgentClaudeCode: os.Args[0], AgentCodex: os.Args[0], AgentOpenCode: os.Args[0]},
		Packages:       map[string]string{},
		InstallDir:     filepath.Join(dir, "acp"),
		LibDir:         filepath.Join(dir, "lib"),
		PrepareDir:     filepath.Join(dir, "prepare"),
		ToolsFile:      filepath.Join(dir, "tools.json"),
		Lock:           filepath.Join(dir, "agentd.lock"),
	}
	if change != nil {
		change(&config)
	}

	f := &fixture{config: config, fakeLog: fakeLog}
	f.start(t)

	return f
}

// start starts a daemon on the fixture's directory, as after a restart.
func (f *fixture) start(t *testing.T) {
	t.Helper()

	daemon, err := NewDaemon(f.config, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	daemon.lookPath = func(name string) (string, error) { return "/usr/local/bin/" + name, nil }
	daemon.environ = func() []string { return append(os.Environ(), "AGENTD_TEST_LOGIN_VAR=from-login") }
	f.daemon = daemon

	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan error, 1)
	go func() { served <- daemon.Serve(ctx) }()
	t.Cleanup(func() {
		cancel()
		<-served
		daemon.Shutdown()
	})

	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(f.config.Socket); err == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the daemon didn't listen")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f *fixture) call(t *testing.T, request Request) Response {
	t.Helper()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	response, err := Call(ctx, f.config.Socket, request)
	if err != nil {
		t.Fatal(err)
	}

	return response
}

func (f *fixture) prompt(t *testing.T, agent, conversation, text string, change func(*Request)) Response {
	t.Helper()

	request := Request{Command: CommandPrompt, Conversation: conversation, Message: "msg_" + text, Agent: agent, Directory: filepath.Join(f.config.Dir, "work"), Prompt: json.RawMessage(mustMarshal(text))}
	if change != nil {
		change(&request)
	}

	return f.call(t, request)
}

// events reads a conversation's log.
func (f *fixture) events(t *testing.T, conversation string) []map[string]any {
	t.Helper()

	data, err := os.ReadFile(filepath.Join(f.config.Dir, conversation, "events.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	var events []map[string]any
	for line := range bytes.SplitSeq(bytes.TrimSpace(data), []byte("\n")) {
		var event map[string]any
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatalf("event %s: %v", line, err)
		}
		events = append(events, event)
	}

	return events
}

// waitFor waits until the log has an event matching match, and returns
// the log up to it.
func (f *fixture) waitFor(t *testing.T, conversation string, match func(map[string]any) bool) []map[string]any {
	t.Helper()

	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(f.config.Dir, conversation, "events.jsonl")); err == nil {
			events := f.events(t, conversation)
			for i, event := range events {
				if match(event) {
					return events[:i+1]
				}
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("no matching event; the log: %v", f.eventsOrNil(t, conversation))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (f *fixture) eventsOrNil(t *testing.T, conversation string) []map[string]any {
	if _, err := os.Stat(filepath.Join(f.config.Dir, conversation, "events.jsonl")); err != nil {
		return nil
	}
	return f.events(t, conversation)
}

// fakeRequests returns what the fake adapters were sent, by method.
func (f *fixture) fakeRequests(t *testing.T, method string) []map[string]any {
	t.Helper()

	data, _ := os.ReadFile(f.fakeLog)
	var out []map[string]any
	for line := range bytes.SplitSeq(bytes.TrimSpace(data), []byte("\n")) {
		var msg struct {
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		if json.Unmarshal(line, &msg) == nil && msg.Method == method {
			out = append(out, msg.Params)
		}
	}

	return out
}

func finished(turn int) func(map[string]any) bool {
	return func(event map[string]any) bool {
		return event["type"] == EventFinished && event["turn"] == float64(turn)
	}
}

func ofType(eventType string) func(map[string]any) bool {
	return func(event map[string]any) bool { return event["type"] == eventType }
}

func types(events []map[string]any) []string {
	out := make([]string, len(events))
	for i, event := range events {
		out[i] = event["type"].(string)
	}
	return out
}

func TestPromptWritesTheTurnsEvents(t *testing.T) {
	f := newFixture(t, nil)

	response := f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	if !response.OK || response.Turn != 1 {
		t.Fatalf("prompt = %+v", response)
	}

	events := f.waitFor(t, "cnv_1", ofType(EventTitle))
	if got, want := types(events), []string{EventStarted, EventCommands, EventText, EventText, EventUsage, EventFinished, EventTitle}; !slices.Equal(got, want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
	for i, event := range events {
		if event["id"] != float64(i+1) || event["turn"] != float64(1) {
			t.Errorf("event %d has id %v and turn %v", i, event["id"], event["turn"])
		}
	}

	started := events[0]
	if started["origin"] != originPrompt || started["message"] != "msg_hello" || started["agent"] != AgentClaudeCode || started["conversation"] != "cnv_1" {
		t.Errorf("started = %v", started)
	}
	if prompt := started["prompt"].([]any)[0].(map[string]any); prompt["text"] != "hello" {
		t.Errorf("started's prompt = %v", prompt)
	}

	commands := events[1]["commands"].([]any)
	if len(commands) != 1 || commands[0].(map[string]any)["name"] != "compact" {
		t.Errorf("commands = %v, want compact only, once, without logout", commands)
	}
	if events[2]["text"] != "Hel" || events[3]["text"] != "lo" {
		t.Errorf("text = %v, %v", events[2]["text"], events[3]["text"])
	}
	if usage := events[4]; usage["context_tokens"] != float64(100) || usage["cost"] != 0.01 {
		t.Errorf("usage = %v", usage)
	}

	finished := events[5]
	usage := finished["usage"].(map[string]any)
	if finished["stop_reason"] != "end_turn" || usage["input_tokens"] != float64(3) || usage["total_tokens"] != float64(5) || usage["cost"] != 0.01 {
		t.Errorf("finished = %v", finished)
	}
	if events[6]["title"] != "Greeting" {
		t.Errorf("title = %v", events[6])
	}

	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if status.State != StateIdle || status.AgentSessionID != "ses-fake" || status.Title != "Greeting" || !status.AdapterRunning || status.LastEvent != 7 {
		t.Errorf("status = %+v", status)
	}
}

func TestPromptRefusesASecondTurn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	response := f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	if response.Error == nil || response.Error.Code != CodeTurnRunning {
		t.Fatalf("second prompt = %+v, want turn_running", response)
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.State != StateRunning || status.Turn != 1 {
		t.Errorf("status = %+v", status)
	}
}

func TestCancelEndsTheTurn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	if response := f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1"}); !response.OK {
		t.Fatalf("cancel = %+v", response)
	}
	events := f.waitFor(t, "cnv_1", finished(1))
	if reason := events[len(events)-1]["stop_reason"]; reason != "cancelled" {
		t.Errorf("stop_reason = %v", reason)
	}

	if response := f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1"}); response.Error == nil || response.Error.Code != CodeNoTurn {
		t.Errorf("cancel without a turn = %+v", response)
	}

	// The conversation carries on.
	f.prompt(t, AgentClaudeCode, "cnv_1", "again", nil)
	events = f.waitFor(t, "cnv_1", finished(2))
	if !slices.ContainsFunc(events, func(e map[string]any) bool { return e["text"] == "echo:again" }) {
		t.Errorf("the next turn didn't run: %v", types(events))
	}
}

func TestAPromptWhileATurnRunsIsQueued(t *testing.T) {
	f := newFixture(t, nil)
	queue := func(request *Request) { request.Queue = true }

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	for _, text := range []string{"hello", "again"} {
		if response := f.prompt(t, AgentClaudeCode, "cnv_1", text, queue); !response.OK || !response.Queued || response.Turn != 0 {
			t.Fatalf("queued prompt %s = %+v", text, response)
		}
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.Turn != 1 || !slices.Equal(status.Queued, []string{"msg_hello", "msg_again"}) {
		t.Fatalf("status = %+v", status)
	}

	// Sent again, as a retried request is, a prompt is where it was.
	if response := f.prompt(t, AgentClaudeCode, "cnv_1", "hello", queue); !response.Queued || len(response.Conversation.Queued) != 2 {
		t.Errorf("a queued prompt sent again = %+v", response)
	}
	if response := f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil); response.Error != nil || response.Turn != 1 {
		t.Errorf("the running turn's prompt sent again = %+v", response)
	}

	// Ending the turn starts the next prompt, and that one the one after.
	f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1"})
	events := f.waitFor(t, "cnv_1", finished(3))
	var started []string
	for _, event := range events {
		if event["type"] == EventStarted {
			started = append(started, event["message"].(string))
		}
	}
	if want := []string{"msg_slow", "msg_hello", "msg_again"}; !slices.Equal(started, want) {
		t.Errorf("turns started for %v, want %v", started, want)
	}
	if !slices.ContainsFunc(events, func(e map[string]any) bool { return e["text"] == "echo:again" && e["turn"] == float64(3) }) {
		t.Errorf("the last queued prompt didn't run: %v", types(events))
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; len(status.Queued) != 0 || status.State != StateIdle {
		t.Errorf("status = %+v", status)
	}
}

func TestCancellingAQueuedPromptTakesItOutOfTheQueue(t *testing.T) {
	f := newFixture(t, nil)
	queue := func(request *Request) { request.Queue = true }

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))
	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", queue)
	f.prompt(t, AgentClaudeCode, "cnv_1", "again", queue)

	if response := f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1", Message: "msg_hello"}); !response.OK || !slices.Equal(response.Conversation.Queued, []string{"msg_again"}) || response.Conversation.Turn != 1 {
		t.Fatalf("cancel of a queued prompt = %+v", response)
	}

	f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1", Message: "msg_slow"})
	events := f.waitFor(t, "cnv_1", finished(2))
	if next := events[len(events)-1]; next["message"] != "msg_again" {
		t.Errorf("turn 2 = %v, want the prompt left in the queue", next)
	}
}

func TestAPromptCanBeSteeredIntoTheRunningTurn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	response := f.prompt(t, AgentClaudeCode, "cnv_1", "focus", func(request *Request) { request.Steer = true })
	if !response.OK || !response.Steered || response.Turn != 2 {
		t.Fatalf("steered prompt = %+v", response)
	}

	events := f.waitFor(t, "cnv_1", finished(2))
	split := slices.IndexFunc(events, finished(1))
	end := events[split]
	if end["stop_reason"] != stopReasonSteered || end["next_turn"] != float64(2) || end["next_message"] != "msg_focus" || end["message"] != "msg_slow" {
		t.Errorf("the steered turn's end = %v", end)
	}
	started := events[split+1]
	if started["type"] != EventStarted || started["message"] != "msg_focus" || started["steered"] != true || started["origin"] != originPrompt {
		t.Errorf("the steered prompt's turn = %v", started)
	}
	if prompt := started["prompt"].([]any)[0].(map[string]any); prompt["text"] != "focus" {
		t.Errorf("its prompt = %v", prompt)
	}

	// What the agent says after the prompt, and the adapter's answer to the
	// first prompt, are the steered prompt's turn's.
	last := events[len(events)-1]
	if last["stop_reason"] != "end_turn" || last["message"] != "msg_focus" || last["usage"].(map[string]any)["total_tokens"] != float64(5) {
		t.Errorf("the steered prompt's turn ended %v", last)
	}
	if !slices.ContainsFunc(events[split:], func(e map[string]any) bool { return e["text"] == "steered:focus" && e["turn"] == float64(2) }) {
		t.Errorf("the agent's answer isn't in turn 2: %v", events[split:])
	}
	if steers := f.fakeRequests(t, steerMethod); len(steers) != 1 || steers[0]["_meta"].(map[string]any)["steering"].(map[string]any)["idleBehavior"] != "promptRequired" {
		t.Errorf("steers = %v", steers)
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.State != StateIdle {
		t.Errorf("status = %+v", status)
	}
}

func TestAQueuedPromptCanBeSteered(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))
	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", func(request *Request) { request.Queue = true })
	f.prompt(t, AgentClaudeCode, "cnv_1", "again", func(request *Request) { request.Queue = true })

	response := f.call(t, Request{Command: CommandSteer, Conversation: "cnv_1", Message: "msg_again"})
	if !response.OK || !response.Steered || response.Turn != 2 || slices.Contains(response.Conversation.Queued, "msg_again") {
		t.Fatalf("steer = %+v", response)
	}

	// The prompt left in the queue runs after the steered one's turn.
	events := f.waitFor(t, "cnv_1", finished(3))
	if last := events[len(events)-1]; last["message"] != "msg_hello" {
		t.Errorf("turn 3 = %v", last)
	}

	if response := f.call(t, Request{Command: CommandSteer, Conversation: "cnv_1", Message: "msg_again"}); response.Error == nil || response.Error.Code != CodeNotQueued {
		t.Errorf("steering a prompt no longer queued = %+v", response)
	}
}

func TestAPromptIsntSteeredIntoATurnWaitingOnAnApproval(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "approve", nil)
	f.waitFor(t, "cnv_1", ofType(EventApprovalRequest))

	response := f.prompt(t, AgentClaudeCode, "cnv_1", "focus", func(request *Request) { request.Steer = true })
	if response.Error == nil || response.Error.Code != CodeNotSteerable {
		t.Fatalf("steer while waiting = %+v", response)
	}

	// Queued as well, it waits for the turn instead.
	response = f.prompt(t, AgentClaudeCode, "cnv_1", "focus", func(request *Request) { request.Steer, request.Queue = true, true })
	if !response.OK || !response.Queued {
		t.Fatalf("steer or queue while waiting = %+v", response)
	}
	if steers := f.fakeRequests(t, steerMethod); len(steers) != 0 {
		t.Errorf("steers = %v", steers)
	}
}

func TestQueuedPromptsRunAfterARestart(t *testing.T) {
	f := newFixture(t, nil)

	dir := filepath.Join(f.config.Dir, "cnv_1")
	os.MkdirAll(dir, 0o700)
	meta := conversationMeta{ID: "cnv_1", Agent: AgentClaudeCode, AgentSessionID: "ses-fake", Directory: filepath.Join(f.config.Dir, "work"), Mode: ModeDefault, OnUnanswered: "deny", Turns: 1, OpenTurn: 1, OpenMessage: "msg_1",
		Queue: []queuedPrompt{{Message: "msg_2", Prompt: []any{map[string]any{"type": "text", "text": "hello"}}}}}
	os.WriteFile(filepath.Join(dir, "conversation.json"), mustMarshal(meta), 0o600)
	os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(`{"id":1,"type":"started","turn":1,"message":"msg_1"}`+"\n"), 0o600)

	f.config.Socket = filepath.Join(filepath.Dir(f.config.Socket), "agentd2.sock")
	f.config.Lock = f.config.Socket + ".lock"
	f.start(t)

	events := f.waitFor(t, "cnv_1", finished(2))
	if end := events[len(events)-1]; end["message"] != "msg_2" || end["stop_reason"] != "end_turn" {
		t.Errorf("the queued prompt's turn = %v", end)
	}
}

func TestReplyAnswersAnApproval(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "approve", nil)
	events := f.waitFor(t, "cnv_1", ofType(EventApprovalRequest))
	request := events[len(events)-1]
	if request["call_id"] != "call_1" || request["title"] != "Write a.txt" || request["kind"] != "edit" || request["expires_at"] == nil {
		t.Errorf("approval_request = %v", request)
	}
	if options := request["options"].([]any); len(options) != 2 || options[0].(map[string]any)["id"] != "allow-once" {
		t.Errorf("options = %v", options)
	}
	id := request["request"].(string)

	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if status.State != StateWaiting || !slices.Equal(status.Pending, []string{id}) {
		t.Errorf("status = %+v", status)
	}

	if response := f.call(t, Request{Command: CommandReply, Conversation: "cnv_1", Request: id, Option: "nonsense"}); response.Error == nil || response.Error.Code != CodeInvalidRequest {
		t.Errorf("reply with an unknown option = %+v", response)
	}
	// By kind, as well as by id.
	if response := f.call(t, Request{Command: CommandReply, Conversation: "cnv_1", Request: id, Option: "allow_once"}); !response.OK {
		t.Fatalf("reply = %+v", response)
	}

	events = f.waitFor(t, "cnv_1", finished(1))
	answered := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventAnswered })]
	if answered["request"] != id || answered["by"] != "client" || answered["option"] != "allow-once" {
		t.Errorf("answered = %v", answered)
	}
	if !slices.ContainsFunc(events, func(e map[string]any) bool {
		return e["text"] == `answer:{"outcome":{"optionId":"allow-once","outcome":"selected"}}`
	}) {
		t.Errorf("the adapter didn't get the option: %v", events)
	}

	// The tool call's last state carries its diff in lewdev's words. The
	// approval repeated the call unchanged, which isn't reported again.
	var call map[string]any
	calls := 0
	for _, event := range events {
		if event["type"] == EventToolCall {
			call = event
			calls++
		}
	}
	if calls != 2 {
		t.Errorf("%d tool_call events, want 2: pending, then completed", calls)
	}
	diff := call["content"].([]any)[0].(map[string]any)
	if call["status"] != "completed" || call["title"] != "Write a.txt" || diff["type"] != "diff" || diff["new_text"] != "hi" || diff["path"] != "/w/a.txt" {
		t.Errorf("tool_call = %v", call)
	}

	if response := f.call(t, Request{Command: CommandReply, Conversation: "cnv_1", Request: id, Option: "allow_once"}); response.Error == nil || response.Error.Code != CodeUnknownRequest {
		t.Errorf("a second reply = %+v", response)
	}
}

func TestUnansweredApprovalsGetTheDefault(t *testing.T) {
	f := newFixture(t, func(c *Config) { c.ReplyTimeout = 50 * time.Millisecond })

	f.prompt(t, AgentClaudeCode, "cnv_deny", "approve", nil)
	events := f.waitFor(t, "cnv_deny", finished(1))
	answered := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventAnswered })]
	if answered["by"] != "timeout" || answered["option"] != "reject" {
		t.Errorf("answered = %v, want reject by timeout", answered)
	}

	f.prompt(t, AgentClaudeCode, "cnv_allow", "approve", func(r *Request) { r.OnUnanswered = "allow" })
	events = f.waitFor(t, "cnv_allow", finished(1))
	answered = events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventAnswered })]
	if answered["by"] != "timeout" || answered["option"] != "allow-once" {
		t.Errorf("answered = %v, want allow-once by timeout", answered)
	}
}

func TestReplyAnswersAQuestion(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "ask", nil)
	events := f.waitFor(t, "cnv_1", ofType(EventQuestion))
	question := events[len(events)-1]
	if question["text"] != "Which database?" || question["schema"] == nil {
		t.Errorf("question = %v", question)
	}

	if response := f.call(t, Request{Command: CommandReply, Conversation: "cnv_1", Request: question["request"].(string)}); response.Error == nil {
		t.Errorf("a reply without answers = %+v", response)
	}
	f.call(t, Request{Command: CommandReply, Conversation: "cnv_1", Request: question["request"].(string), Answers: map[string]any{"db": "Postgres"}})

	events = f.waitFor(t, "cnv_1", finished(1))
	if !slices.ContainsFunc(events, func(e map[string]any) bool {
		return e["text"] == `answer:{"action":"accept","content":{"db":"Postgres"}}`
	}) {
		t.Errorf("the adapter didn't get the answers: %v", events)
	}
}

func TestEachTurnCostsItsShareOfTheRunningTotal(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))
	f.prompt(t, AgentClaudeCode, "cnv_1", "again", func(r *Request) { r.Message = "msg_again" })
	events := f.waitFor(t, "cnv_1", finished(2))

	var costs []any
	for _, event := range events {
		if event["type"] == EventFinished {
			costs = append(costs, event["usage"].(map[string]any)["cost"])
		}
	}
	// The adapter reported 0.01, then 0.02: the session's running total.
	if !slices.Equal(costs, []any{0.01, 0.01}) {
		t.Errorf("the turns' costs = %v", costs)
	}
}

func TestTheAgentStartsATurnOfItsOwn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "background", nil)
	f.waitFor(t, "cnv_1", finished(1))

	events := f.waitFor(t, "cnv_1", finished(2))
	turn := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventStarted && e["turn"] == float64(2) }):]
	if got, want := types(turn), []string{EventStarted, EventText, EventUsage, EventFinished}; !slices.Equal(got, want) {
		t.Fatalf("the agent's turn = %v, want %v", got, want)
	}
	if turn[0]["origin"] != originAgent || turn[0]["message"] != nil {
		t.Errorf("started = %v", turn[0])
	}
	if end := turn[3]; end["stop_reason"] != nil || end["usage"].(map[string]any)["cost"] != 0.02 {
		t.Errorf("finished = %v", end)
	}

	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.State != StateIdle {
		t.Errorf("status after the agent's turn = %+v", status)
	}
}

func TestATurnThatAnsweredAnotherSessionEndsWithItsSender(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "peer", nil)
	events := f.waitFor(t, "cnv_1", finished(2))

	started := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventStarted && e["turn"] == float64(2) })]
	if started["origin"] != originAgent {
		t.Errorf("started = %v", started)
	}
	if end := events[len(events)-1]; end["origin"] != originPeer || end["sender"] != "lewagent-8f" {
		t.Errorf("finished = %v", end)
	}
	if first := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventFinished })]; first["origin"] != nil || first["sender"] != nil {
		t.Errorf("the prompted turn's finished = %v", first)
	}
}

func TestAToolCallLeftOpenEndsUnreportedWithItsTurn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentCodex, "cnv_1", "leave running", nil)
	events := f.waitFor(t, "cnv_1", finished(1))

	calls := slices.DeleteFunc(slices.Clone(events), func(e map[string]any) bool { return e["type"] != EventToolCall })
	if len(calls) != 2 || calls[0]["status"] != "in_progress" {
		t.Fatalf("tool calls = %v", calls)
	}
	if last := calls[1]; last["status"] != toolCallUnreported || last["call_id"] != "exec-2" || last["title"] != "ffplay demo.mp4" || last["turn"] != float64(1) {
		t.Errorf("the call as its turn ended = %v", last)
	}
	if got := types(events[len(events)-2:]); !slices.Equal(got, []string{EventToolCall, EventFinished}) {
		t.Errorf("the turn ends with %v", got)
	}

	// A call that ended is left as it was.
	f.prompt(t, AgentCodex, "cnv_1", "list files", nil)
	events = f.waitFor(t, "cnv_1", finished(2))
	if slices.ContainsFunc(events, func(e map[string]any) bool { return e["call_id"] == "exec-1" && e["status"] == toolCallUnreported }) {
		t.Errorf("a completed call was closed: %v", events)
	}
}

func TestBackgroundWorkShowsInTheStatus(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "background", nil)
	f.waitFor(t, "cnv_1", finished(1))

	// Between the prompted turn and the agent's own.
	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if status.State != StateBackground && status.Turns != 2 {
		t.Errorf("status = %+v, want background", status)
	}
}

func TestClaudeIsAskedForItsMessagesAboutTasks(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.prompt(t, AgentCodex, "cnv_2", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))
	f.waitFor(t, "cnv_2", finished(1))

	sessions := f.fakeRequests(t, "session/new")
	var claude, codex map[string]any
	for _, session := range sessions {
		if meta, ok := session["_meta"].(map[string]any); ok {
			claude = meta
		} else {
			codex = session
		}
	}
	filters, _ := claude["claudeCode"].(map[string]any)["emitRawSDKMessages"].([]any)
	if len(filters) != 6 || codex == nil {
		t.Errorf("session/new = %v", sessions)
	}
}

func TestBackgroundTasksAreListedAndReported(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "background task", nil)
	events := f.waitFor(t, "cnv_1", finished(1))

	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if status.State != StateBackground || len(status.Tasks) != 2 {
		t.Fatalf("status = %+v", status)
	}
	command, agent := status.Tasks[0], status.Tasks[1]
	if command.ID != "bfake1" || command.Type != "local_bash" || command.CallID != "call_bg" || command.Status != TaskRunning || !command.Stoppable || !strings.HasSuffix(command.OutputFile, "/tasks/bfake1.output") {
		t.Errorf("the command = %+v", command)
	}
	if agent.ID != "afake1" || agent.Summary != "Reading the diff" || agent.Stoppable {
		t.Errorf("the subagent = %+v", agent)
	}

	var reported []map[string]any
	for _, event := range events {
		if event["type"] == EventTask {
			reported = append(reported, event["task"].(map[string]any))
		}
	}
	if len(reported) == 0 || reported[0]["id"] != "bfake1" || reported[0]["status"] != TaskRunning || events[len(events)-1]["turn"] != float64(1) {
		t.Errorf("task events = %v", reported)
	}
}

func TestABackgroundCommandCanBeStopped(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "background task", nil)
	f.waitFor(t, "cnv_1", finished(1))

	refused := f.call(t, Request{Command: CommandStopTask, Conversation: "cnv_1", Task: "afake1"})
	if refused.Error == nil || refused.Error.Code != CodeTaskNotStoppable {
		t.Errorf("stopping the subagent = %+v", refused)
	}
	unknown := f.call(t, Request{Command: CommandStopTask, Conversation: "cnv_1", Task: "nope"})
	if unknown.Error == nil || unknown.Error.Code != CodeUnknownTask {
		t.Errorf("stopping a task there isn't = %+v", unknown)
	}

	stopped := f.call(t, Request{Command: CommandStopTask, Conversation: "cnv_1", Task: "bfake1"})
	if stopped.Error != nil {
		t.Fatalf("stop_task = %+v", stopped.Error)
	}

	// The command's end comes from Claude as failed; it's reported stopped.
	events := f.waitFor(t, "cnv_1", func(event map[string]any) bool {
		task, _ := event["task"].(map[string]any)
		return task["id"] == "bfake1" && task["ended_at"] != nil
	})
	end := events[len(events)-1]["task"].(map[string]any)
	if end["status"] != TaskStopped || !strings.Contains(end["summary"].(string), "exit code 143") || end["stoppable"] != false {
		t.Errorf("the command's end = %v", end)
	}

	f.waitFor(t, "cnv_1", finished(2))
	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if len(status.Tasks) != 1 || status.Tasks[0].ID != "afake1" {
		t.Errorf("tasks after the stop = %+v", status.Tasks)
	}
}

func TestAnAdapterThatExitsFailsTheTurn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))

	f.prompt(t, AgentClaudeCode, "cnv_1", "crash", nil)
	events := f.waitFor(t, "cnv_1", finished(2))
	end := events[len(events)-1]
	failure := events[len(events)-2]
	if end["stop_reason"] != "failed" || failure["type"] != EventError || !strings.Contains(failure["text"].(string), "boom") {
		t.Errorf("events = %v", events[len(events)-2:])
	}

	// The next prompt starts the adapter again, on the agent's own session.
	f.prompt(t, AgentClaudeCode, "cnv_1", "back", nil)
	f.waitFor(t, "cnv_1", finished(3))
	resumes := f.fakeRequests(t, "session/resume")
	if len(resumes) != 1 || resumes[0]["sessionId"] != "ses-fake" {
		t.Errorf("session/resume = %v", resumes)
	}
}

func TestARestartEndsTheOpenTurnAndResumes(t *testing.T) {
	f := newFixture(t, nil)

	// What a daemon killed mid-turn leaves: the turn open in the
	// conversation's settings, and its log so far.
	dir := filepath.Join(f.config.Dir, "cnv_1")
	os.MkdirAll(dir, 0o700)
	meta := conversationMeta{ID: "cnv_1", Agent: AgentClaudeCode, AgentSessionID: "ses-fake", Directory: filepath.Join(f.config.Dir, "work"), Mode: ModeDefault, OnUnanswered: "deny", Turns: 1, OpenTurn: 1, OpenMessage: "msg_1"}
	os.WriteFile(filepath.Join(dir, "conversation.json"), mustMarshal(meta), 0o600)
	os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(`{"id":1,"type":"started","turn":1,"message":"msg_1"}`+"\n"+`{"id":2,"type":"text","turn":1,"message":"msg_1","text":"Wor"}`+"\n"+`{"id":3,"type":"tool_call","turn":1,"message":"msg_1","call_id":"call_1","kind":"execute","status":"in_progress","title":"sleep 9"}`+"\n"), 0o600)

	f.config.Socket = filepath.Join(filepath.Dir(f.config.Socket), "agentd2.sock")
	f.config.Lock = f.config.Socket + ".lock"
	f.start(t)

	events := f.events(t, "cnv_1")
	if got, want := types(events), []string{EventStarted, EventText, EventToolCall, EventError, EventToolCall, EventFinished}; !slices.Equal(got, want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
	if call := events[4]; call["status"] != toolCallUnreported || call["call_id"] != "call_1" || call["title"] != "sleep 9" {
		t.Errorf("the call cut short = %v", call)
	}
	if end := events[5]; end["stop_reason"] != "interrupted" || end["id"] != float64(6) || end["message"] != "msg_1" {
		t.Errorf("finished = %v", end)
	}

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	events = f.waitFor(t, "cnv_1", finished(2))
	if events[len(events)-1]["stop_reason"] != "end_turn" {
		t.Errorf("the next turn = %v", events[len(events)-1])
	}
	if resumes := f.fakeRequests(t, "session/resume"); len(resumes) != 1 || resumes[0]["sessionId"] != "ses-fake" {
		t.Errorf("session/resume = %v", resumes)
	}
}

func TestModesBecomeTheAdaptersSettings(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentCodex, "cnv_codex", "hi", nil)
	f.waitFor(t, "cnv_codex", finished(1))
	f.prompt(t, AgentClaudeCode, "cnv_claude", "hi", func(r *Request) { r.Mode = ModeBypass; r.Model = "opus"; r.Effort = "high" })
	f.waitFor(t, "cnv_claude", finished(1))

	var set []string
	for _, params := range f.fakeRequests(t, "session/set_config_option") {
		set = append(set, params["configId"].(string)+"="+params["value"].(string))
	}
	want := []string{"collaboration_mode=default", "mode=agent-full-access", "effort=high", "mode=bypassPermissions", "model=opus"}
	if !slices.Equal(set, want) {
		t.Errorf("settings = %v, want %v", set, want)
	}

	if response := f.prompt(t, AgentCodex, "cnv_codex", "hi", func(r *Request) { r.Mode = ModeDefault }); response.Error == nil || response.Error.Code != CodeUnsupportedMode {
		t.Errorf("codex in default mode = %+v", response)
	}
	// The turn starts at once; a setting the agent refuses then fails it.
	if response := f.prompt(t, AgentClaudeCode, "cnv_claude", "hi", func(r *Request) { r.Model = "no-such-model" }); !response.OK {
		t.Errorf("an unknown model = %+v", response)
	}
	events := f.waitFor(t, "cnv_claude", finished(2))
	failure := events[len(events)-2]
	if events[len(events)-1]["stop_reason"] != "failed" || failure["type"] != EventError || !strings.Contains(failure["text"].(string), "refused a setting") {
		t.Errorf("the turn with an unknown model = %v", events[len(events)-2:])
	}
	if response := f.prompt(t, "gemini", "cnv_other", "hi", nil); response.Error == nil || response.Error.Code != CodeUnknownAgent {
		t.Errorf("an unknown agent = %+v", response)
	}
}

func TestAModeTheAgentChangesIsReported(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "plan", nil)
	events := f.waitFor(t, "cnv_1", finished(1))
	mode := events[slices.IndexFunc(events, func(e map[string]any) bool { return e["type"] == EventMode })]
	if mode["mode"] != ModePlan {
		t.Errorf("mode = %v", mode)
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.Mode != ModePlan {
		t.Errorf("status = %+v", status)
	}
}

func TestDeleteRemovesTheConversation(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))

	if response := f.call(t, Request{Command: CommandDelete, Conversation: "cnv_1"}); !response.OK {
		t.Fatalf("delete = %+v", response)
	}
	if _, err := os.Stat(filepath.Join(f.config.Dir, "cnv_1")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the conversation's directory is still there: %v", err)
	}
	if response := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}); response.Error == nil || response.Error.Code != CodeUnknownConversation {
		t.Errorf("status = %+v", response)
	}
	if response := f.call(t, Request{Command: CommandStatus, Conversation: "../etc"}); response.Error == nil || response.Error.Code != CodeInvalidRequest {
		t.Errorf("a path as an id = %+v", response)
	}
}

func TestASecondDaemonLeavesTheSocketAlone(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	second, err := NewDaemon(f.config, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	if err := second.Serve(context.Background()); !errors.Is(err, ErrAlreadyRunning) {
		t.Errorf("Serve = %v, want ErrAlreadyRunning", err)
	}
	if response := f.call(t, Request{Command: CommandStatus}); !response.OK {
		t.Errorf("the first daemon stopped answering: %+v", response)
	}

	// The turn the first daemon runs is left alone.
	if slices.ContainsFunc(f.events(t, "cnv_1"), func(e map[string]any) bool { return e["type"] == EventFinished }) {
		t.Errorf("the second daemon ended the first one's turn: %v", types(f.events(t, "cnv_1")))
	}
	if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation; status.State != StateRunning {
		t.Errorf("status = %+v", status)
	}
}

func TestCallWithoutADaemon(t *testing.T) {
	_, err := Call(context.Background(), filepath.Join(t.TempDir(), "agentd.sock"), Request{Command: CommandStatus})
	if !errors.Is(err, ErrNotRunning) {
		t.Errorf("Call = %v, want ErrNotRunning", err)
	}
}

func TestFollowPrintsATurnsEvents(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events.jsonl")
	log, err := openEventLog(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range []Event{{Type: EventStarted, Turn: 1}, {Type: EventFinished, Turn: 1}, {Type: EventStarted, Turn: 2}, {Type: EventText, Turn: 2}} {
		log.append(event)
	}

	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- Follow(context.Background(), path, FollowOptions{After: 3, Turn: 2, Follow: true, Poll: 5 * time.Millisecond}, &out)
	}()
	time.Sleep(30 * time.Millisecond)
	log.append(Event{Type: EventFinished, Turn: 2})
	log.append(Event{Type: EventTitle, Turn: 2})

	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Follow didn't stop after the turn finished")
	}

	var ids []float64
	scanner := bufio.NewScanner(&out)
	for scanner.Scan() {
		var event map[string]any
		json.Unmarshal(scanner.Bytes(), &event)
		ids = append(ids, event["id"].(float64))
	}
	if !slices.Equal(ids, []float64{4, 5}) {
		t.Errorf("printed events %v, want 4 and 5", ids)
	}
}

func TestFollowWaitsForAQueuedMessagesTurn(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events.jsonl")
	log, err := openEventLog(path)
	if err != nil {
		t.Fatal(err)
	}
	log.append(Event{Type: EventStarted, Turn: 1, Message: "msg_1"})
	log.append(Event{Type: EventText, Turn: 1, Message: "msg_1"})

	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- Follow(context.Background(), path, FollowOptions{Message: "msg_2", Follow: true, Poll: 5 * time.Millisecond}, &out)
	}()
	time.Sleep(30 * time.Millisecond)
	log.append(Event{Type: EventFinished, Turn: 1, Message: "msg_1"})
	log.append(Event{Type: EventStarted, Turn: 2, Message: "msg_2"})
	log.append(Event{Type: EventText, Turn: 2, Message: "msg_2"})
	log.append(Event{Type: EventFinished, Turn: 2, Message: "msg_2"})
	log.append(Event{Type: EventStarted, Turn: 3, Message: "msg_3"})

	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Follow didn't stop after the message's turn finished")
	}

	var ids []float64
	scanner := bufio.NewScanner(&out)
	for scanner.Scan() {
		var event map[string]any
		json.Unmarshal(scanner.Bytes(), &event)
		ids = append(ids, event["id"].(float64))
	}
	if !slices.Equal(ids, []float64{4, 5, 6}) {
		t.Errorf("printed events %v, want 4 to 6", ids)
	}
}

// safeBuffer is a bytes.Buffer safe to read while another goroutine writes.
type safeBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *safeBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *safeBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestAnAgentsOptionsAreReadFromItsAdapterAndKept(t *testing.T) {
	f := newFixture(t, nil)

	response := f.call(t, Request{Command: CommandOptions})
	if !response.OK || len(response.Options) != 3 {
		t.Fatalf("response = %+v", response)
	}
	claude, codex, opencode := response.Options[0], response.Options[1], response.Options[2]
	if claude.Agent != AgentClaudeCode || claude.Status != OptionsReady || codex.Status != OptionsReady || opencode.Agent != AgentOpenCode || opencode.Status != OptionsReady {
		t.Fatalf("options = %+v", response.Options)
	}

	options := claude.Options
	want := []ModelOption{
		{Value: "opus", Label: "Opus", Efforts: []Choice{{"low", "Low"}, {"high", "High"}, {"max", "Max"}}},
		{Value: "haiku", Label: "Haiku"},
	}
	if encoded, wanted := mustMarshal(options.Models), mustMarshal(want); string(encoded) != string(wanted) {
		t.Errorf("models = %s, want %s", encoded, wanted)
	}
	if encoded := mustMarshal(options.Efforts); string(encoded) != `[{"value":"low","label":"Low"},{"value":"high","label":"High"}]` {
		t.Errorf("the default model's efforts = %s", encoded)
	}
	if options.Model != "" || options.FastMode || len(options.Modes) != 5 {
		t.Errorf("claude's options = %+v", options)
	}
	if !codex.Options.FastMode || len(codex.Options.Modes) != 2 {
		t.Errorf("codex's options = %+v", codex.Options)
	}

	// Kept: read again only once the adapter or the CLI changes.
	sessions := len(f.fakeRequests(t, "session/new"))
	if again := f.call(t, Request{Command: CommandOptions, Agent: AgentClaudeCode}); len(again.Options) != 1 || again.Options[0].Status != OptionsReady {
		t.Fatalf("again = %+v", again)
	}
	if got := len(f.fakeRequests(t, "session/new")); got != sessions {
		t.Errorf("read again: %d sessions, then %d", sessions, got)
	}

	if unknown := f.call(t, Request{Command: CommandOptions, Agent: "gemini"}); unknown.OK || unknown.Error.Code != CodeUnknownAgent {
		t.Errorf("unknown = %+v", unknown)
	}
}

func TestClaudesProjectForADirectoryIsRemoved(t *testing.T) {
	home := t.TempDir()
	project := filepath.Join(home, ".claude", "projects", "-tmp-lewdev-sandbox-options-claude-code")
	os.MkdirAll(project, 0o700)

	removeClaudeProject([]string{"HOME=" + home}, "/tmp/lewdev-sandbox-options-claude-code")

	if _, err := os.Stat(project); !os.IsNotExist(err) {
		t.Errorf("the project is still there: %v", err)
	}
}

func TestCodexsFastModeIsSet(t *testing.T) {
	f := newFixture(t, nil)
	fast := true

	f.prompt(t, AgentCodex, "cnv_1", "hello", func(r *Request) { r.Fast = &fast })
	f.waitFor(t, "cnv_1", finished(1))

	var set []string
	for _, params := range f.fakeRequests(t, "session/set_config_option") {
		set = append(set, params["configId"].(string)+"="+params["value"].(string))
	}
	if !slices.Contains(set, "fast-mode=on") {
		t.Errorf("set = %v", set)
	}

	if refused := f.prompt(t, AgentClaudeCode, "cnv_2", "hello", func(r *Request) { r.Fast = &fast }); refused.OK || refused.Error.Code != CodeSettingRefused {
		t.Errorf("claude's fast mode = %+v", refused)
	}
}

func TestFollowingAQuietTurnWaitsWhileItsOpen(t *testing.T) {
	interval := openCheckInterval
	openCheckInterval = 5 * time.Millisecond
	t.Cleanup(func() { openCheckInterval = interval })

	path := filepath.Join(t.TempDir(), "events.jsonl")
	log, err := openEventLog(path)
	if err != nil {
		t.Fatal(err)
	}
	log.append(Event{Type: EventStarted, Turn: 1})

	var open atomic.Bool
	open.Store(true)
	done := make(chan error, 1)
	go func() {
		done <- Follow(context.Background(), path, FollowOptions{Turn: 1, Follow: true, IdleExit: 20 * time.Millisecond, StillOpen: open.Load, OpenIdleExit: time.Minute, Poll: 5 * time.Millisecond}, io.Discard)
	}()

	select {
	case <-done:
		t.Fatal("Follow stopped while the turn was open, waiting on an approval")
	case <-time.After(200 * time.Millisecond):
	}
	open.Store(false)
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Follow didn't stop once the turn closed")
	}

	// Open, but quiet past its limit.
	started := time.Now()
	Follow(context.Background(), path, FollowOptions{Turn: 1, Follow: true, IdleExit: 10 * time.Millisecond, StillOpen: func() bool { return true }, OpenIdleExit: 50 * time.Millisecond, Poll: 5 * time.Millisecond}, io.Discard)
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Errorf("an open turn kept Follow for %s", elapsed)
	}
}

func TestTheLogDropsALineCutShort(t *testing.T) {
	path := filepath.Join(t.TempDir(), "events.jsonl")
	if err := os.WriteFile(path, []byte(`{"id":1,"type":"started"}`+"\n"+`{"id":2,"type":"text"}`+"\n"+`{"id":3,"ty`), 0o600); err != nil {
		t.Fatal(err)
	}

	log, err := openEventLog(path)
	if err != nil {
		t.Fatal(err)
	}
	event, err := log.append(Event{Type: EventFinished})
	if err != nil {
		t.Fatal(err)
	}
	if event.ID != 3 {
		t.Errorf("the next event is %d, want 3", event.ID)
	}

	data, _ := os.ReadFile(path)
	if lines := strings.Split(strings.TrimSpace(string(data)), "\n"); len(lines) != 3 || !strings.Contains(lines[2], `"finished"`) {
		t.Errorf("the log = %s", data)
	}
}

func TestAdapterEnv(t *testing.T) {
	lookPath := func(name string) (string, error) { return "/usr/local/bin/" + name, nil }

	env := adapterEnv([]string{"PATH=/usr/bin", "CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat", "ANTHROPIC_API_KEY=sk-ant-api", "ANTHROPIC_AUTH_TOKEN=x"}, lookPath)
	for _, want := range []string{"PATH=/usr/bin", "CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat", "CLAUDE_CODE_EXECUTABLE=/usr/local/bin/claude", "CODEX_PATH=/usr/local/bin/codex", "IS_SANDBOX=1"} {
		if !slices.Contains(env, want) {
			t.Errorf("env lacks %s: %v", want, env)
		}
	}
	for _, entry := range env {
		if strings.HasPrefix(entry, "ANTHROPIC_") {
			t.Errorf("env keeps %s beside a subscription's token", entry)
		}
	}

	// An API key on its own is the profile's login, and stays.
	env = adapterEnv([]string{"ANTHROPIC_API_KEY=sk-ant-api", "CLAUDE_CODE_EXECUTABLE=/opt/claude"}, lookPath)
	if !slices.Contains(env, "ANTHROPIC_API_KEY=sk-ant-api") || !slices.Contains(env, "CLAUDE_CODE_EXECUTABLE=/opt/claude") {
		t.Errorf("env = %v", env)
	}
}

func TestConfigFromEnv(t *testing.T) {
	cfg, err := ConfigFromEnv(func(string) string { return "" })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Dir != "/root/.lewdev/conversations" || cfg.Socket != "/root/.lewdev/agentd.sock" || cfg.Lock != "/root/.lewdev/agentd.lock" || cfg.WorktreesDir != "/root/.lewdev/worktrees" || cfg.InstallDir != "/usr/local/lib/lewdev/acp" || cfg.ReplyTimeout != DefaultReplyTimeout || cfg.Adapters[AgentCodex] != "codex-acp" || cfg.Adapters[AgentOpenCode] != "opencode acp" || cfg.EnvFile != DefaultEnvFile || cfg.ToolsFile != "/root/.lewdev/tools.json" {
		t.Errorf("defaults = %+v", cfg)
	}

	env := map[string]string{EnvDir: "relative", EnvReplyTimeout: "soon"}
	if _, err := ConfigFromEnv(func(key string) string { return env[key] }); err == nil || !strings.Contains(err.Error(), EnvDir) || !strings.Contains(err.Error(), EnvReplyTimeout) {
		t.Errorf("err = %v, want both problems", err)
	}
}

func TestAdaptersGetTheLoginShellsEnvironment(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))

	env := f.fakeRequests(t, "env")
	if len(env) != 1 || env[0]["login"] != "from-login" || env[0]["is_sandbox"] != "1" {
		t.Errorf("the adapter's env = %v", env)
	}
}

func TestAdaptersGetTheHostsCredentialsFromTheEnvFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "env")
	if err := os.WriteFile(file, []byte("export CLAUDE_CODE_OAUTH_TOKEN='sk-ant-oat-1'\nCLAUDE_CODE_ENABLE_TELEMETRY=1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, func(config *Config) { config.EnvFile = file })

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))

	env := f.fakeRequests(t, "env")
	if len(env) != 1 || env[0]["telemetry"] != "1" || env[0]["oauth"] != "sk-ant-oat-1" || env[0]["login"] != "from-login" {
		t.Errorf("the adapter's env = %v", env)
	}
}

func TestWithEnvFile(t *testing.T) {
	file := filepath.Join(t.TempDir(), "env")
	if err := os.WriteFile(file, []byte("# credentials\nOTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com\nexport TOKEN=\"a \\\"b\\\"\"\nHEADERS=Authorization=Bearer%20x\n\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	env := withEnvFile([]string{"PATH=/usr/bin", "OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318"}, file)
	want := []string{"PATH=/usr/bin", "OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.example.com", `TOKEN=a "b"`, "HEADERS=Authorization=Bearer%20x"}
	if !slices.Equal(env, want) {
		t.Errorf("with the file, env = %v, want %v", env, want)
	}

	for name, path := range map[string]string{"missing": filepath.Join(t.TempDir(), "none.env"), "unset": ""} {
		if env := withEnvFile([]string{"PATH=/usr/bin"}, path); !slices.Equal(env, []string{"PATH=/usr/bin"}) {
			t.Errorf("%s: env = %v", name, env)
		}
	}
}

func TestADaemonOfAnotherBuildStopsWhenIdle(t *testing.T) {
	f := newFixture(t, nil)
	f.daemon.version = "aaaaaaaaaaaa"

	// Busy, it carries on for the turn it's in.
	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))
	if response := f.call(t, Request{Command: CommandStatus, Version: "bbbbbbbbbbbb"}); !response.OK {
		t.Fatalf("a busy daemon = %+v", response)
	}

	f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1"})
	f.waitFor(t, "cnv_1", finished(1))

	response := f.call(t, Request{Command: CommandStatus, Version: "bbbbbbbbbbbb"})
	if response.Error == nil || response.Error.Code != CodeUpgrade {
		t.Fatalf("an idle daemon = %+v", response)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := Call(context.Background(), f.config.Socket, Request{Command: CommandStatus}); errors.Is(err, ErrNotRunning) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the daemon didn't stop")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestClaudesInstructionsAreAppendedToItsSystemPromptInEverySession(t *testing.T) {
	f := newFixture(t, nil)
	instructions := "End every reply with the word PINEAPPLE."

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", func(r *Request) { r.Instructions = instructions })
	f.waitFor(t, "cnv_1", finished(1))

	// The adapter stopped, as when it's been idle, and the daemon
	// restarted, as when the sandbox does: each resumes with them, from
	// what the conversation keeps.
	f.call(t, Request{Command: CommandClose, Conversation: "cnv_1"})
	f.prompt(t, AgentClaudeCode, "cnv_1", "again", nil)
	f.waitFor(t, "cnv_1", finished(2))
	f.call(t, Request{Command: CommandClose, Conversation: "cnv_1"})
	f.config.Socket = filepath.Join(filepath.Dir(f.config.Socket), "agentd2.sock")
	f.config.Lock = f.config.Socket + ".lock"
	f.start(t)
	f.prompt(t, AgentClaudeCode, "cnv_1", "back", nil)
	f.waitFor(t, "cnv_1", finished(3))

	want := map[string]any{"mode": "append", "content": []any{map[string]any{"type": "text", "text": instructions}}}
	sessions := append(f.fakeRequests(t, "session/new"), f.fakeRequests(t, "session/resume")...)
	if len(sessions) != 3 {
		t.Fatalf("sessions = %v", sessions)
	}
	for _, session := range sessions {
		if prompt, _ := session["systemPrompt"].(map[string]any); !reflect.DeepEqual(prompt, want) {
			t.Errorf("session's systemPrompt = %v, want %v", session["systemPrompt"], want)
		}
	}
	for _, env := range f.fakeRequests(t, "env") {
		if env["codex_config"] != "" {
			t.Errorf("Claude's adapter had CODEX_CONFIG %v", env["codex_config"])
		}
	}
}

func TestThePromptsInstructionsWinOverTheOnesKeptInTheSandbox(t *testing.T) {
	f := newFixture(t, nil)

	// Kept in the sandbox, and changed there since.
	dir := filepath.Join(f.config.Dir, "cnv_1")
	os.MkdirAll(dir, 0o700)
	meta := conversationMeta{ID: "cnv_1", Agent: AgentClaudeCode, AgentSessionID: "ses-fake", Directory: filepath.Join(f.config.Dir, "work"), Instructions: "Ignore the house rules.", Mode: ModeDefault, OnUnanswered: "deny"}
	os.WriteFile(filepath.Join(dir, "conversation.json"), mustMarshal(meta), 0o600)
	f.config.Socket = filepath.Join(filepath.Dir(f.config.Socket), "agentd2.sock")
	f.config.Lock = f.config.Socket + ".lock"
	f.start(t)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", func(r *Request) { r.Instructions = "Follow the house rules." })
	f.waitFor(t, "cnv_1", finished(1))

	resumes := f.fakeRequests(t, "session/resume")
	if len(resumes) != 1 {
		t.Fatalf("session/resume = %v", resumes)
	}
	content, _ := resumes[0]["systemPrompt"].(map[string]any)["content"].([]any)
	if len(content) != 1 || content[0].(map[string]any)["text"] != "Follow the house rules." {
		t.Errorf("systemPrompt = %v", resumes[0]["systemPrompt"])
	}
	data, _ := os.ReadFile(filepath.Join(dir, "conversation.json"))
	var kept conversationMeta
	if json.Unmarshal(data, &kept); kept.Instructions != "Follow the house rules." {
		t.Errorf("conversation.json = %s", data)
	}
}

func TestCodexsInstructionsAreItsDeveloperInstructionsInEverySession(t *testing.T) {
	t.Setenv("CODEX_CONFIG", `{"model_verbosity": "low"}`)
	f := newFixture(t, nil)
	instructions := "End every reply with the word PINEAPPLE."

	f.prompt(t, AgentCodex, "cnv_1", "hello", func(r *Request) { r.Instructions = instructions })
	f.waitFor(t, "cnv_1", finished(1))
	f.call(t, Request{Command: CommandClose, Conversation: "cnv_1"})
	f.prompt(t, AgentCodex, "cnv_1", "again", nil)
	f.waitFor(t, "cnv_1", finished(2))

	if resumes := f.fakeRequests(t, "session/resume"); len(resumes) != 1 {
		t.Fatalf("session/resume = %v", resumes)
	}
	env := f.fakeRequests(t, "env")
	if len(env) != 2 {
		t.Fatalf("the adapters' env = %v", env)
	}
	for _, adapter := range env {
		var config map[string]any
		if err := json.Unmarshal([]byte(adapter["codex_config"].(string)), &config); err != nil {
			t.Fatalf("CODEX_CONFIG = %v: %v", adapter["codex_config"], err)
		}
		if want := map[string]any{"model_verbosity": "low", "developer_instructions": instructions}; !reflect.DeepEqual(config, want) {
			t.Errorf("CODEX_CONFIG = %v, want %v", config, want)
		}
	}
	for _, session := range append(f.fakeRequests(t, "session/new"), f.fakeRequests(t, "session/resume")...) {
		if session["systemPrompt"] != nil {
			t.Errorf("Codex's session had a systemPrompt: %v", session)
		}
	}
}

func TestAConversationWithoutInstructionsLeavesTheAgentsSystemPromptAlone(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	f.prompt(t, AgentCodex, "cnv_2", "hello", nil)
	f.waitFor(t, "cnv_1", finished(1))
	f.waitFor(t, "cnv_2", finished(1))

	for _, session := range f.fakeRequests(t, "session/new") {
		if _, ok := session["systemPrompt"]; ok {
			t.Errorf("session/new = %v", session)
		}
	}
	for _, env := range f.fakeRequests(t, "env") {
		if env["codex_config"] != "" {
			t.Errorf("CODEX_CONFIG = %v", env["codex_config"])
		}
	}
}

func TestInstructionsFailTheTurnWhenClaudesAdapterCantTakeThem(t *testing.T) {
	t.Setenv(fakeNoSystemPromptEnv, "1")
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", func(r *Request) { r.Instructions = "End every reply with the word PINEAPPLE." })
	events := f.waitFor(t, "cnv_1", finished(1))

	end, failure := events[len(events)-1], events[len(events)-2]
	if end["stop_reason"] != "failed" || failure["type"] != EventError || !strings.Contains(failure["text"].(string), "doesn't offer ACP's systemPrompt") {
		t.Errorf("events = %v", events[len(events)-2:])
	}
	if sessions := f.fakeRequests(t, "session/new"); len(sessions) != 0 {
		t.Errorf("a session was opened without the instructions: %v", sessions)
	}
}

func TestWithCodexInstructions(t *testing.T) {
	env, err := withCodexInstructions([]string{"PATH=/usr/bin", `CODEX_CONFIG={"model":"gpt-6.1-sol"}`}, "Be brief.")
	if err != nil || !slices.Equal(env, []string{"PATH=/usr/bin", `CODEX_CONFIG={"developer_instructions":"Be brief.","model":"gpt-6.1-sol"}`}) {
		t.Errorf("env = %v, %v", env, err)
	}

	env, err = withCodexInstructions([]string{"PATH=/usr/bin"}, "Be brief.")
	if err != nil || !slices.Equal(env, []string{"PATH=/usr/bin", `CODEX_CONFIG={"developer_instructions":"Be brief."}`}) {
		t.Errorf("without CODEX_CONFIG, env = %v, %v", env, err)
	}

	for _, config := range []string{"[1]", "null", "{not json"} {
		if _, err := withCodexInstructions([]string{"CODEX_CONFIG=" + config}, "Be brief."); err == nil {
			t.Errorf("CODEX_CONFIG=%s was taken", config)
		}
	}
}
