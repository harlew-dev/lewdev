// Package mcp is lewdev-sandbox mcp: an MCP server over stdio, JSON-RPC 2.0
// one message per line, serving lewdev's agent tools to the agents in the
// sandbox. A call goes to the host through the daemon, or is answered as
// the tool says to while lewdev isn't connected; see package tools.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"sync"

	"github.com/harlew-dev/lewdev/sandbox/internal/tools"
)

// ProtocolVersion is the MCP version the server speaks.
const ProtocolVersion = "2025-06-18"

// JSON-RPC error codes.
const (
	codeParseError     = -32700
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
	codeInternalError  = -32603
)

// Server serves the tools in Env to one client.
type Server struct {
	Env     tools.Env
	Caller  tools.Caller
	Version string

	writeMu sync.Mutex
	out     *bufio.Writer
}

type message struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// Serve reads requests from in and answers on out until in ends. Each
// request runs on its own, so a slow tool call holds up nothing else.
func (s *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	s.out = bufio.NewWriter(out)
	reader := bufio.NewReaderSize(in, 64<<10)

	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				s.take(ctx, line)
			}()
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

func (s *Server) take(ctx context.Context, line []byte) {
	if len(trimSpace(line)) == 0 {
		return
	}
	var msg message
	if err := json.Unmarshal(line, &msg); err != nil {
		s.write(map[string]any{"jsonrpc": "2.0", "id": nil, "error": rpcError{codeParseError, "Parse error"}})
		return
	}
	isRequest := len(msg.ID) > 0 && string(msg.ID) != "null"
	if msg.Method == "" {
		// A response to a request the server never makes.
		return
	}

	result, rerr := s.handle(ctx, msg)
	if !isRequest {
		return
	}
	if rerr != nil {
		s.write(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "error": rerr})
		return
	}
	s.write(map[string]any{"jsonrpc": "2.0", "id": msg.ID, "result": result})
}

func (s *Server) handle(ctx context.Context, msg message) (any, *rpcError) {
	switch msg.Method {
	case "initialize":
		return map[string]any{
			"protocolVersion": ProtocolVersion,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": "lewdev", "version": s.Version},
		}, nil

	case "notifications/initialized", "notifications/cancelled":
		return nil, nil

	case "ping":
		return map[string]any{}, nil

	case "tools/list":
		list, err := tools.Load(s.Env.ToolsFile)
		if err != nil {
			return nil, &rpcError{codeInternalError, err.Error()}
		}
		out := make([]any, 0, len(list))
		for _, tool := range list {
			entry := map[string]any{"name": tool.Name, "inputSchema": tool.InputSchema}
			if tool.Description != "" {
				entry["description"] = tool.Description
			}
			out = append(out, entry)
		}
		return map[string]any{"tools": out}, nil

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(msg.Params, &params); err != nil || params.Name == "" {
			return nil, &rpcError{codeInvalidParams, "tools/call needs a tool's name."}
		}
		result, err := tools.Call(ctx, s.Env, params.Name, params.Arguments, s.Caller)
		if err != nil {
			return toolResult(errorText(err), true), nil
		}
		return toolResult(string(result), false), nil

	default:
		return nil, &rpcError{codeMethodNotFound, "Method not found: " + msg.Method}
	}
}

// toolResult is a tools/call result: the JSON answer as text.
func toolResult(text string, isError bool) map[string]any {
	result := map[string]any{"content": []any{map[string]any{"type": "text", "text": text}}}
	if isError {
		result["isError"] = true
	}

	return result
}

func errorText(err error) string {
	var toolErr *tools.ToolError
	if errors.As(err, &toolErr) {
		return toolErr.Message
	}

	return err.Error()
}

func (s *Server) write(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	s.out.Write(append(data, '\n'))
	s.out.Flush()
}

func trimSpace(b []byte) []byte {
	start, end := 0, len(b)
	for start < end && (b[start] == ' ' || b[start] == '\n' || b[start] == '\r' || b[start] == '\t') {
		start++
	}
	for end > start && (b[end-1] == ' ' || b[end-1] == '\n' || b[end-1] == '\r' || b[end-1] == '\t') {
		end--
	}

	return b[start:end]
}
