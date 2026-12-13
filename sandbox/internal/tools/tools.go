// Package tools is lewdev's agent tools as the sandbox sees them: the list
// the host writes to tools.json, a call through the daemon to the host, and
// what a tool does while lewdev isn't connected: queue the call in the
// outbox, answer from the cache the host left, or fail.
package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/agentd"
	"github.com/harlew-dev/lewdev/sandbox/internal/ulid"
)

// What a tool does while lewdev isn't connected.
const (
	OfflineQueue = "queue"
	OfflineCache = "cache"
	OfflineFail  = "fail"
)

// Tool is one of the tools tools.json lists.
type Tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"inputSchema,omitempty"`
	Offline     string          `json:"offline,omitempty"`
	CacheFile   string          `json:"cacheFile,omitempty"`
}

// Caller is who calls a tool: the conversation and agent, when an agent in
// a conversation does.
type Caller struct {
	Conversation string `json:"conversation,omitempty"`
	Agent        string `json:"agent,omitempty"`
}

// CallerFromEnv reads the caller from LEWDEV_CONVERSATION and LEWDEV_AGENT,
// which agentd gives the MCP server it starts for a conversation.
func CallerFromEnv(getenv func(string) string) Caller {
	return Caller{Conversation: getenv("LEWDEV_CONVERSATION"), Agent: getenv("LEWDEV_AGENT")}
}

// Env is where the tools, the outbox, the cache and the daemon are.
type Env struct {
	ToolsFile string
	Home      string
	Socket    string

	// Timeout bounds the wait for the host's answer, beyond the daemon's
	// own; zero is 75 seconds.
	Timeout time.Duration

	// Now is the clock; nil is time.Now.
	Now func() time.Time
}

// EnvFromEnv reads the paths through getenv, as agentd does.
func EnvFromEnv(getenv func(string) string) Env {
	home := agentd.Home(getenv)
	socket := getenv(agentd.EnvSocket)
	if socket == "" {
		socket = filepath.Join(home, "agentd.sock")
	}

	return Env{ToolsFile: agentd.ToolsFile(getenv), Home: home, Socket: socket}
}

func (e Env) now() time.Time {
	if e.Now != nil {
		return e.Now()
	}

	return time.Now()
}

// OutboxPath and CacheDir are in lewdev's directory.
func (e Env) OutboxPath() string { return filepath.Join(e.Home, "outbox.jsonl") }
func (e Env) CacheDir() string   { return filepath.Join(e.Home, "cache") }

// Load reads the tool list. Without the file, there are no tools.
func Load(path string) ([]Tool, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return []Tool{}, nil
	}
	if err != nil {
		return nil, err
	}
	var file struct {
		Tools []Tool `json:"tools"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, fmt.Errorf("reading %s: %w", path, err)
	}
	out := make([]Tool, 0, len(file.Tools))
	for _, tool := range file.Tools {
		if tool.Name == "" {
			continue
		}
		if len(tool.InputSchema) == 0 || string(tool.InputSchema) == "null" {
			tool.InputSchema = json.RawMessage(`{"type":"object"}`)
		}
		out = append(out, tool)
	}

	return out, nil
}

// ToolError is a call that failed: the tool's own answer, or lewdev not
// being there to give one.
type ToolError struct {
	Message string
}

func (e *ToolError) Error() string { return e.Message }

// NotConnected is a fail tool's answer while lewdev isn't connected.
const NotConnected = "lewdev isn't connected"

// Call runs a tool: through the daemon and the host's channel when they're
// there, else as the tool says to while lewdev isn't connected. The result
// is the JSON to give the caller; a *ToolError is the tool's failure.
func Call(ctx context.Context, env Env, name string, input json.RawMessage, caller Caller) (json.RawMessage, error) {
	list, err := Load(env.ToolsFile)
	if err != nil {
		return nil, err
	}
	var tool *Tool
	for i := range list {
		if list[i].Name == name {
			tool = &list[i]
		}
	}
	if tool == nil {
		return nil, &ToolError{Message: fmt.Sprintf("There's no tool %q.", name)}
	}
	input = compactInput(input)
	if !json.Valid(input) {
		return nil, &ToolError{Message: "The tool's input isn't JSON."}
	}
	callerJSON, _ := json.Marshal(caller)

	timeout := env.Timeout
	if timeout <= 0 {
		timeout = agentd.DefaultToolCallTimeout + 15*time.Second
	}
	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	response, err := agentd.Call(callCtx, env.Socket, agentd.Request{Command: agentd.CommandToolCall, Tool: name, Input: input, Caller: callerJSON})
	switch {
	case errors.Is(err, agentd.ErrNotRunning):
		return offline(env, *tool, input, callerJSON)
	case err != nil:
		return nil, &ToolError{Message: "lewdev-sandbox's daemon didn't answer: " + err.Error()}
	case response.OK:
		if len(response.Result) == 0 {
			return json.RawMessage(`null`), nil
		}
		return response.Result, nil
	case response.Error != nil && response.Error.Code == agentd.CodeNotConnected:
		return offline(env, *tool, input, callerJSON)
	case response.Error != nil:
		return nil, &ToolError{Message: response.Error.Message}
	default:
		return nil, &ToolError{Message: "lewdev-sandbox's daemon gave no answer."}
	}
}

func compactInput(input json.RawMessage) json.RawMessage {
	trimmed := strings.TrimSpace(string(input))
	if trimmed == "" || trimmed == "null" {
		return json.RawMessage(`{}`)
	}

	return json.RawMessage(trimmed)
}

// offline answers a call while lewdev isn't connected, as the tool says to.
func offline(env Env, tool Tool, input, caller json.RawMessage) (json.RawMessage, error) {
	switch tool.Offline {
	case OfflineQueue:
		entry := Entry{ID: ulid.At(env.now()), Tool: tool.Name, Input: input, Caller: caller, At: env.now().UTC()}
		if err := Outbox(env.OutboxPath()).Append(entry); err != nil {
			return nil, &ToolError{Message: "lewdev isn't connected, and the call couldn't be queued: " + err.Error()}
		}
		return json.Marshal(map[string]any{"queued": true, "id": entry.ID})

	case OfflineCache:
		path, err := cachePath(env.CacheDir(), tool.CacheFile)
		if err != nil {
			return nil, &ToolError{Message: NotConnected + ", and " + err.Error()}
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, &ToolError{Message: NotConnected + ", and it left no copy of " + tool.Name + "'s answer."}
		}
		var cached any = string(data)
		if json.Valid(data) {
			cached = json.RawMessage(data)
		}
		answer := map[string]any{
			"cached": cached,
			"stale":  true,
			"note":   NotConnected + ": this is the copy it left when it last synced, which may be out of date.",
		}
		if info, err := os.Stat(path); err == nil {
			answer["cached_at"] = info.ModTime().UTC().Format(time.RFC3339)
		}
		return json.Marshal(answer)

	default:
		return nil, &ToolError{Message: NotConnected + "."}
	}
}

// cachePath is a tool's cache file, which must be in the cache directory.
func cachePath(dir, file string) (string, error) {
	if file == "" {
		return "", errors.New("the tool names no cache file")
	}
	clean := filepath.Clean(file)
	if filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", errors.New("the tool's cache file is outside lewdev's cache")
	}

	return filepath.Join(dir, clean), nil
}
