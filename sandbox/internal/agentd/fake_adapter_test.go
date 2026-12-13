package agentd

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The test binary stands in for an adapter when started with this set: a
// scripted ACP agent, whose prompts name what it does.
const fakeAdapterEnv = "AGENTD_FAKE_ADAPTER"

// fakeLogEnv names a file the fake adapter writes every request and
// notification it gets to, one JSON object per line.
const fakeLogEnv = "AGENTD_FAKE_LOG"

// fakeNoSystemPromptEnv, set, has the fake adapter not offer ACP's
// systemPrompt, as an adapter too old for it.
const fakeNoSystemPromptEnv = "AGENTD_FAKE_NO_SYSTEM_PROMPT"

func init() {
	if os.Getenv(fakeAdapterEnv) == "1" {
		runFakeAdapter()
		os.Exit(0)
	}
}

// fakeAdapter is the scripted agent.
type fakeAdapter struct {
	writeMu sync.Mutex
	nextID  int
	mu      sync.Mutex
	waiting map[string]chan json.RawMessage
	cancel  chan struct{}

	// steered takes prompts steered into a slow turn while one runs; nil
	// between them.
	steered chan string

	// cost is the session's running total, which it reports, as Claude's
	// adapter does.
	cost float64

	// schema is the output schema the session was last opened with, as
	// Claude's adapter takes it.
	schema json.RawMessage
}

func runFakeAdapter() {
	f := &fakeAdapter{waiting: map[string]chan json.RawMessage{}, cancel: make(chan struct{}, 1)}

	var record *os.File
	if path := os.Getenv(fakeLogEnv); path != "" {
		record, _ = os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	}

	if record != nil {
		entry, _ := json.Marshal(map[string]any{"method": "env", "params": map[string]any{"login": os.Getenv("AGENTD_TEST_LOGIN_VAR"), "is_sandbox": os.Getenv("IS_SANDBOX"), "telemetry": os.Getenv("CLAUDE_CODE_ENABLE_TELEMETRY"), "resource": os.Getenv("OTEL_RESOURCE_ATTRIBUTES"), "codex_config": os.Getenv("CODEX_CONFIG"), "codex_path": os.Getenv("CODEX_PATH"), "codex": os.Getenv(CodexProxyEnv), "oauth": os.Getenv("CLAUDE_CODE_OAUTH_TOKEN"), "claude": os.Getenv("CLAUDE_CODE_EXECUTABLE"), "path": os.Getenv("PATH")}})
		record.Write(append(entry, '\n'))
	}

	reader := bufio.NewReader(os.Stdin)
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil {
			return
		}
		var msg rpcMessage
		if json.Unmarshal(line, &msg) != nil {
			continue
		}
		if msg.Method == "" {
			f.mu.Lock()
			answer := f.waiting[string(msg.ID)]
			f.mu.Unlock()
			if answer != nil {
				answer <- msg.Result
			}
			continue
		}
		if record != nil {
			record.Write(line)
		}
		f.handle(msg)
	}
}

func (f *fakeAdapter) send(msg rpcMessage) {
	msg.JSONRPC = "2.0"
	data, _ := json.Marshal(msg)
	f.writeMu.Lock()
	defer f.writeMu.Unlock()
	os.Stdout.Write(append(data, '\n'))
}

func (f *fakeAdapter) answer(id json.RawMessage, result any) {
	f.send(rpcMessage{ID: id, Result: mustMarshal(result)})
}

func (f *fakeAdapter) update(update map[string]any) {
	f.send(rpcMessage{Method: "session/update", Params: mustMarshal(map[string]any{"sessionId": "ses-fake", "update": update})})
}

// sdkMessage sends one of Claude's own messages, as Claude's adapter does
// for a session that asks for them.
func (f *fakeAdapter) sdkMessage(message map[string]any) {
	message["type"] = "system"
	f.send(rpcMessage{Method: "_claude/sdkMessage", Params: mustMarshal(map[string]any{"sessionId": "ses-fake", "message": message})})
}

// result sends Claude's result for a prompted turn, with its structured
// output when it has one.
func (f *fakeAdapter) result(structuredOutput json.RawMessage) {
	message := map[string]any{"type": "result", "subtype": "success", "result": string(structuredOutput), "origin": map[string]any{"kind": "human"}}
	if structuredOutput != nil {
		message["structured_output"] = structuredOutput
	}
	f.send(rpcMessage{Method: "_claude/sdkMessage", Params: mustMarshal(map[string]any{"sessionId": "ses-fake", "message": message})})
}

// ask sends a request to the client and waits for its answer.
func (f *fakeAdapter) ask(method string, params any) json.RawMessage {
	f.mu.Lock()
	f.nextID++
	id := fmt.Sprintf(`"fake-%d"`, f.nextID)
	answer := make(chan json.RawMessage, 1)
	f.waiting[id] = answer
	f.mu.Unlock()

	f.send(rpcMessage{ID: json.RawMessage(id), Method: method, Params: mustMarshal(params)})

	return <-answer
}

// fakeEfforts are the fake agent's thinking levels, under both agents' ids
// for them; a group among them, as adapters may send.
func fakeEfforts(values ...string) []any {
	var choices []any
	for _, value := range values {
		choices = append(choices, map[string]any{"value": value, "name": strings.ToUpper(value[:1]) + value[1:]})
	}
	grouped := []any{map[string]any{"group": "levels", "name": "Levels", "options": choices}}

	return []any{
		map[string]any{"id": "effort", "category": "thought_level", "currentValue": "default", "options": grouped},
		map[string]any{"id": "reasoning_effort", "category": "thought_level", "currentValue": "default", "options": grouped},
	}
}

func (f *fakeAdapter) handle(msg rpcMessage) {
	options := append([]any{
		map[string]any{"id": "mode", "currentValue": "default", "options": []any{map[string]any{"value": "default", "name": "Manual"}, map[string]any{"value": "plan", "name": "Plan"}}},
		map[string]any{"id": "model", "currentValue": "default", "options": []any{
			map[string]any{"value": "default", "name": "Default (recommended)"},
			map[string]any{"value": "opus", "name": "Opus"},
			map[string]any{"value": "haiku", "name": "Haiku"},
		}},
		map[string]any{"id": "fast-mode", "category": "model_config", "currentValue": "off", "options": []any{map[string]any{"value": "off", "name": "Off"}, map[string]any{"value": "on", "name": "On"}}},
	}, fakeEfforts("default", "low", "high")...)

	switch msg.Method {
	case "initialize":
		capabilities := map[string]any{"loadSession": true, "sessionCapabilities": map[string]any{"resume": map[string]any{}, "systemPrompt": map[string]any{"mode": map[string]any{"override": map[string]any{}}}}}
		if os.Getenv(fakeNoSystemPromptEnv) == "1" {
			capabilities["sessionCapabilities"] = map[string]any{"resume": map[string]any{}}
		}
		f.answer(msg.ID, map[string]any{"protocolVersion": 1, "agentCapabilities": capabilities, "_meta": map[string]any{"steering": map[string]any{"supported": true}}})
	case "_session/steering":
		var params struct {
			Prompt []struct {
				Text string `json:"text"`
			} `json:"prompt"`
		}
		json.Unmarshal(msg.Params, &params)
		f.mu.Lock()
		steered := f.steered
		f.mu.Unlock()
		if steered == nil {
			f.answer(msg.ID, map[string]any{"outcome": "promptRequired", "reason": "noRunningTurn"})
			return
		}
		f.answer(msg.ID, map[string]any{"outcome": "injected"})
		steered <- params.Prompt[0].Text
	case "session/new", "session/resume":
		var params struct {
			Meta struct {
				ClaudeCode struct {
					Options struct {
						OutputFormat struct {
							Schema json.RawMessage `json:"schema"`
						} `json:"outputFormat"`
					} `json:"options"`
				} `json:"claudeCode"`
			} `json:"_meta"`
		}
		json.Unmarshal(msg.Params, &params)
		f.mu.Lock()
		f.schema = params.Meta.ClaudeCode.Options.OutputFormat.Schema
		f.mu.Unlock()
		f.answer(msg.ID, map[string]any{"sessionId": "ses-fake", "configOptions": options})
	case "session/set_config_option":
		var params struct {
			ConfigID string `json:"configId"`
			Value    string `json:"value"`
		}
		json.Unmarshal(msg.Params, &params)
		if params.Value == "no-such-model" {
			f.send(rpcMessage{ID: msg.ID, Error: &rpcError{Code: -32603, Message: "Invalid value for config option model"}})
			return
		}
		changed := []any{map[string]any{"id": params.ConfigID, "currentValue": params.Value}}
		// A model has its own thinking levels: Opus more, Haiku none.
		switch {
		case params.ConfigID == "model" && params.Value == "opus":
			changed = append(changed, fakeEfforts("low", "high", "max")...)
		case params.ConfigID == "model" && params.Value == "haiku":
		case params.ConfigID == "model":
			changed = append(changed, fakeEfforts("default", "low", "high")...)
		}
		f.answer(msg.ID, map[string]any{"configOptions": changed})
	case "session/cancel":
		select {
		case f.cancel <- struct{}{}:
		default:
		}
	case "session/prompt":
		go f.prompt(msg)
	}
}

// schemaTitle is an output schema's title, which the fake agent answers
// with, so a test sees which schema it answered in.
func schemaTitle(schema json.RawMessage) any {
	var fields map[string]any
	json.Unmarshal(schema, &fields)

	return fields["title"]
}

func (f *fakeAdapter) prompt(msg rpcMessage) {
	var params struct {
		Prompt []struct {
			Text string `json:"text"`
		} `json:"prompt"`
	}
	json.Unmarshal(msg.Params, &params)
	text := params.Prompt[0].Text

	commands := map[string]any{"sessionUpdate": "available_commands_update", "availableCommands": []any{
		map[string]any{"name": "compact", "description": "Compact the conversation"},
		map[string]any{"name": "logout", "description": "Sign out"},
	}}
	f.update(commands)
	f.update(commands)

	chunk := func(text string) {
		f.update(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": text}})
	}
	spend := func(amount float64) float64 {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.cost += amount
		return f.cost
	}
	endTurn := func(reason string) {
		f.update(map[string]any{"sessionUpdate": "usage_update", "used": 100, "size": 1000, "cost": map[string]any{"amount": spend(0.01), "currency": "USD"}})
		f.answer(msg.ID, map[string]any{"stopReason": reason, "usage": map[string]any{"inputTokens": 3, "outputTokens": 2, "totalTokens": 5}})
	}

	switch {
	case text == "hello":
		chunk("Hel")
		chunk("lo")
		endTurn("end_turn")
		f.update(map[string]any{"sessionUpdate": "session_info_update", "title": "Greeting"})

	case text == "approve":
		f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "call_1", "kind": "edit", "status": "pending", "title": "Write a.txt"})
		result := f.ask("session/request_permission", map[string]any{
			"sessionId": "ses-fake",
			"toolCall":  map[string]any{"toolCallId": "call_1", "title": "Write a.txt"},
			"options": []any{
				map[string]any{"optionId": "allow-once", "name": "Allow", "kind": "allow_once"},
				map[string]any{"optionId": "reject", "name": "Reject", "kind": "reject_once"},
			},
		})
		f.update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "call_1", "status": "completed", "content": []any{
			map[string]any{"type": "diff", "path": "/w/a.txt", "oldText": nil, "newText": "hi"},
		}})
		chunk("answer:" + string(result))
		endTurn("end_turn")

	case text == "ask":
		result := f.ask("elicitation/create", map[string]any{
			"sessionId": "ses-fake", "mode": "form", "message": "Which database?",
			"requestedSchema": map[string]any{"type": "object", "properties": map[string]any{"db": map[string]any{"type": "string", "enum": []any{"Postgres", "MySQL"}}}},
		})
		chunk("answer:" + string(result))
		endTurn("end_turn")

	case text == "slow":
		// Until it's cancelled, or a prompt is steered into it, which it
		// answers and ends.
		steered := make(chan string, 1)
		f.mu.Lock()
		f.steered = steered
		f.mu.Unlock()
		defer func() {
			f.mu.Lock()
			f.steered = nil
			f.mu.Unlock()
		}()
		for {
			select {
			case <-f.cancel:
				f.answer(msg.ID, map[string]any{"stopReason": "cancelled"})
				return
			case text := <-steered:
				f.update(map[string]any{"sessionUpdate": "usage_update", "used": 100, "size": 1000, "cost": map[string]any{"amount": spend(0.01), "currency": "USD"}})
				chunk("steered:" + text)
				endTurn("end_turn")
				return
			case <-time.After(10 * time.Millisecond):
				chunk(".")
			}
		}

	case text == "background":
		f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "call_bg", "kind": "execute", "status": "completed", "title": "sleep 1", "rawInput": map[string]any{"command": "sleep 1", "run_in_background": true}})
		endTurn("end_turn")
		time.Sleep(100 * time.Millisecond)
		chunk("The background command finished.")
		f.update(map[string]any{"sessionUpdate": "usage_update", "used": 120, "size": 1000, "cost": map[string]any{"amount": spend(0.02), "currency": "USD"}, "_meta": map[string]any{"_claude/origin": map[string]any{"kind": "task-notification"}}})

	case text == "background task":
		// As Claude leaves a command running in the background, its own
		// process group writing to its output file, beside a subagent; and
		// reports on the command once it ends, by itself or stopped.
		output := filepath.Join(filepath.Dir(os.Getenv(fakeLogEnv)), "tasks", "bfake1.output")
		os.MkdirAll(filepath.Dir(output), 0o700)
		file, _ := os.Create(output)
		command := exec.Command("sleep", "30")
		command.Stdout, command.Stderr = file, file
		command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
		command.Start()
		file.Close()

		f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "call_bg", "kind": "execute", "status": "completed", "title": "sleep 30", "rawInput": map[string]any{"command": "sleep 30", "run_in_background": true}})
		f.sdkMessage(map[string]any{"subtype": "background_tasks_changed", "tasks": []any{map[string]any{"task_id": "bfake1", "task_type": "local_bash", "description": "sleep 30"}}})
		f.sdkMessage(map[string]any{"subtype": "task_started", "task_id": "bfake1", "tool_use_id": "call_bg", "task_type": "local_bash", "description": "sleep 30", "is_backgrounded": true})
		f.sdkMessage(map[string]any{"subtype": "task_started", "task_id": "afake1", "tool_use_id": "call_agent", "task_type": "local_agent", "description": "Review the diff", "is_backgrounded": true})
		f.sdkMessage(map[string]any{"subtype": "background_tasks_changed", "tasks": []any{
			map[string]any{"task_id": "bfake1", "task_type": "local_bash", "description": "sleep 30"},
			map[string]any{"task_id": "afake1", "task_type": "local_agent", "description": "Review the diff"},
		}})
		f.sdkMessage(map[string]any{"subtype": "task_progress", "task_id": "afake1", "description": "Review the diff", "summary": "Reading the diff", "usage": map[string]any{"total_tokens": 10, "tool_uses": 1, "duration_ms": 5}})
		f.update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "call_bg", "rawOutput": "Command running in background with ID: bfake1. Output is being written to: " + output + ". You will be notified when it completes."})
		endTurn("end_turn")

		command.Wait()
		f.sdkMessage(map[string]any{"subtype": "task_updated", "task_id": "bfake1", "patch": map[string]any{"status": "failed", "end_time": 1}})
		f.sdkMessage(map[string]any{"subtype": "task_notification", "task_id": "bfake1", "tool_use_id": "call_bg", "status": "failed", "output_file": output, "summary": `Background command "sleep 30" failed with exit code 143`})
		f.sdkMessage(map[string]any{"subtype": "background_tasks_changed", "tasks": []any{map[string]any{"task_id": "afake1", "task_type": "local_agent", "description": "Review the diff"}}})
		chunk("The command stopped.")
		f.update(map[string]any{"sessionUpdate": "usage_update", "used": 120, "size": 1000, "cost": map[string]any{"amount": spend(0.02), "currency": "USD"}, "_meta": map[string]any{"_claude/origin": map[string]any{"kind": "task-notification"}}})

	case text == "peer":
		// As Claude answers a message from another session that arrives
		// once the turn is over.
		endTurn("end_turn")
		time.Sleep(50 * time.Millisecond)
		chunk("Thanks, I'll leave the commits alone.")
		f.update(map[string]any{"sessionUpdate": "usage_update", "used": 120, "size": 1000, "cost": map[string]any{"amount": spend(0.02), "currency": "USD"}, "_meta": map[string]any{"_claude/origin": map[string]any{"kind": "peer", "from": "uds:/tmp/lewagent-8f.sock", "name": "lewagent-8f"}}})

	case text == "list files":
		// As Codex reports a command it recognises: no input, its output in
		// its own metadata, a piece at a time.
		f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "exec-1", "kind": "read", "title": "List files", "status": "in_progress"})
		f.update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "exec-1", "_meta": map[string]any{"terminal_output_delta": map[string]any{"data": "a.txt\n", "terminal_id": "exec-1"}}})
		f.update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "exec-1", "status": "completed", "rawOutput": map[string]any{"exit_code": 0}, "_meta": map[string]any{
			"terminal_output_delta": map[string]any{"data": "b.md\n", "terminal_id": "exec-1"},
			"terminal_exit":         map[string]any{"exit_code": 0, "signal": nil, "terminal_id": "exec-1"},
		}})
		chunk("Two files.")
		endTurn("end_turn")

	case text == "leave running":
		// As Codex leaves a command running and ends its turn, without
		// reporting on the command again.
		f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "exec-2", "kind": "execute", "title": "ffplay demo.mp4", "status": "in_progress", "rawInput": map[string]any{"command": "ffplay demo.mp4"}})
		chunk("It's playing.")
		endTurn("end_turn")

	case text == "answer":
		// Answers in the turn's output schema, naming its title: as Claude,
		// with a StructuredOutput call and its result; as Codex, behind
		// lewdev-sandbox's stand-in for codex, with its last message, after a
		// message of commentary and a tool call.
		if schemaFile := os.Getenv(CodexOutputSchemaEnv); schemaFile != "" {
			var wanted codexOutputSchema
			data, _ := os.ReadFile(schemaFile)
			json.Unmarshal(data, &wanted)
			message := func(id, text string) {
				f.update(map[string]any{"sessionUpdate": "agent_message_chunk", "messageId": id, "content": map[string]any{"type": "text", "text": text}})
			}
			message("msg-1", "Looking at ")
			message("msg-1", "the files.")
			f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "exec-1", "kind": "read", "title": "List files", "status": "completed"})
			output := string(mustMarshal(map[string]any{"thread": wanted.Thread, "title": schemaTitle(wanted.Schema)}))
			message("msg-2", output[:5])
			message("msg-2", output[5:])
		} else {
			f.mu.Lock()
			schema := f.schema
			f.mu.Unlock()
			chunk("Here it is.")
			if schema != nil {
				output := mustMarshal(map[string]any{"title": schemaTitle(schema)})
				f.update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "call_out", "kind": "other", "title": "StructuredOutput", "status": "completed", "rawInput": json.RawMessage(output)})
				f.result(output)
			} else {
				f.result(nil)
			}
		}
		endTurn("end_turn")

	case text == "plan":
		f.update(map[string]any{"sessionUpdate": "current_mode_update", "currentModeId": "plan"})
		endTurn("end_turn")

	case strings.HasPrefix(text, "crash"):
		fmt.Fprintln(os.Stderr, "boom")
		os.Exit(3)

	default:
		chunk("echo:" + text)
		endTurn("end_turn")
	}
}
