package agentd

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"sync"
)

// rpcMessage is a JSON-RPC 2.0 message: a request, a notification or a
// response. ACP sends one per line.
type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// rpcError is a JSON-RPC error.
type rpcError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *rpcError) Error() string {
	if len(e.Data) > 0 && string(e.Data) != "null" {
		return fmt.Sprintf("%s (%d): %s", e.Message, e.Code, e.Data)
	}

	return fmt.Sprintf("%s (%d)", e.Message, e.Code)
}

// errConnectionClosed is a call whose connection closed before it was
// answered: the adapter exited.
var errConnectionClosed = errors.New("the adapter's connection closed")

// rpcHandlers handle what the other side sends. They're called one at a
// time, in the order messages arrive, so a turn's updates stay in order
// and all come before the prompt's answer. They mustn't block: a request
// is answered later, with respond.
type rpcHandlers struct {
	notification func(method string, params json.RawMessage)
	request      func(id json.RawMessage, method string, params json.RawMessage)
}

// rpcConn is one side of a JSON-RPC connection over newline-delimited
// streams, such as an adapter's stdin and stdout.
type rpcConn struct {
	handlers rpcHandlers

	writeMu sync.Mutex
	w       io.Writer

	mu      sync.Mutex
	nextID  int64
	pending map[int64]pendingCall
	closed  bool

	done chan struct{}
}

// pendingCall is a request waiting for its answer, which goes to answered
// in the reading goroutine, in order with what else arrives.
type pendingCall struct {
	answered func(msg rpcMessage, ok bool)
}

// newRPCConn starts reading r, and writes to w.
func newRPCConn(r io.Reader, w io.Writer, handlers rpcHandlers) *rpcConn {
	c := &rpcConn{handlers: handlers, w: w, pending: map[int64]pendingCall{}, done: make(chan struct{})}
	go c.read(r)

	return c
}

// Done is closed once the other side's stream ends.
func (c *rpcConn) Done() <-chan struct{} {
	return c.done
}

func (c *rpcConn) read(r io.Reader) {
	defer c.close()

	reader := bufio.NewReader(r)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			c.dispatch(line)
		}
		if err != nil {
			return
		}
	}
}

func (c *rpcConn) dispatch(line []byte) {
	var msg rpcMessage
	if err := json.Unmarshal(line, &msg); err != nil {
		return
	}

	switch {
	case msg.Method != "" && len(msg.ID) > 0:
		if c.handlers.request != nil {
			c.handlers.request(msg.ID, msg.Method, msg.Params)
		}
	case msg.Method != "":
		if c.handlers.notification != nil {
			c.handlers.notification(msg.Method, msg.Params)
		}
	default:
		id, err := strconv.ParseInt(string(msg.ID), 10, 64)
		if err != nil {
			return
		}
		c.mu.Lock()
		call, ok := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if ok {
			call.answered(msg, true)
		}
	}
}

func (c *rpcConn) close() {
	c.mu.Lock()
	c.closed = true
	pending := c.pending
	c.pending = map[int64]pendingCall{}
	c.mu.Unlock()

	for _, call := range pending {
		call.answered(rpcMessage{}, false)
	}
	close(c.done)
}

// call sends a request and waits for its answer, decoding its result into
// result unless that's nil.
func (c *rpcConn) call(ctx context.Context, method string, params, result any) error {
	answer := make(chan error, 1)
	id, err := c.send(method, params, func(msg rpcMessage, ok bool) {
		answer <- decodeAnswer(method, msg, ok, result)
	})
	if err != nil {
		return err
	}

	select {
	case err := <-answer:
		return err
	case <-ctx.Done():
		c.forget(id)
		return fmt.Errorf("%s: %w", method, ctx.Err())
	}
}

// callAsync sends a request, and calls answered with its answer from the
// reading goroutine: after every message the other side sent before it,
// and before any it sends after. A prompt's answer must come after the
// turn's updates, and before the title sent once it's answered.
func (c *rpcConn) callAsync(method string, params any, answered func(result json.RawMessage, err error)) error {
	_, err := c.send(method, params, func(msg rpcMessage, ok bool) {
		var result json.RawMessage
		err := decodeAnswer(method, msg, ok, &result)
		answered(result, err)
	})

	return err
}

func (c *rpcConn) send(method string, params any, answered func(rpcMessage, bool)) (int64, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return 0, errConnectionClosed
	}
	c.nextID++
	id := c.nextID
	c.pending[id] = pendingCall{answered: answered}
	c.mu.Unlock()

	if err := c.write(rpcMessage{ID: json.RawMessage(strconv.FormatInt(id, 10)), Method: method, Params: mustMarshal(params)}); err != nil {
		c.forget(id)
		return 0, err
	}

	return id, nil
}

func (c *rpcConn) forget(id int64) {
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
}

func decodeAnswer(method string, msg rpcMessage, ok bool, result any) error {
	if !ok {
		return errConnectionClosed
	}
	if msg.Error != nil {
		return msg.Error
	}
	if result != nil && len(msg.Result) > 0 {
		if err := json.Unmarshal(msg.Result, result); err != nil {
			return fmt.Errorf("reading %s's answer: %w", method, err)
		}
	}

	return nil
}

// notify sends a notification.
func (c *rpcConn) notify(method string, params any) error {
	return c.write(rpcMessage{Method: method, Params: mustMarshal(params)})
}

// respond answers a request the other side sent.
func (c *rpcConn) respond(id json.RawMessage, result any) error {
	return c.write(rpcMessage{ID: id, Result: mustMarshal(result)})
}

// respondError refuses a request the other side sent.
func (c *rpcConn) respondError(id json.RawMessage, code int, message string) error {
	return c.write(rpcMessage{ID: id, Error: &rpcError{Code: code, Message: message}})
}

func (c *rpcConn) write(msg rpcMessage) error {
	msg.JSONRPC = "2.0"
	line, err := json.Marshal(msg)
	if err != nil {
		return err
	}

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.w.Write(append(line, '\n'))

	return err
}

// mustMarshal encodes what this package builds itself, which always
// encodes.
func mustMarshal(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	data, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Sprintf("agentd: encoding %T: %v", v, err))
	}

	return data
}
