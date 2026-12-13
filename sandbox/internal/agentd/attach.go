package agentd

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/prepare"
)

// A channel (lewdev-sandbox channel, which the host runs) attaches to the
// daemon by sending {"command":"attach"} as a connection's first line. The
// connection then carries newline-delimited JSON frames both ways for as
// long as it's open, as the channel carries them to and from the host:
//
//	daemon → channel  hello, result, events, tool.call, pong, error
//	channel → daemon  command, follow, unfollow, tool.result, ping
//
// The daemon sends hello first. Agents' tool calls go to the channel
// attached last.

// Frame types.
const (
	FrameHello      = "hello"
	FrameCommand    = "command"
	FrameResult     = "result"
	FrameFollow     = "follow"
	FrameUnfollow   = "unfollow"
	FrameEvents     = "events"
	FrameToolCall   = "tool.call"
	FrameToolResult = "tool.result"
	FramePing       = "ping"
	FramePong       = "pong"
	FrameError      = "error"
)

// Frame is any frame, as read. Which fields it has depends on its type.
type Frame struct {
	Type         string            `json:"type"`
	ID           string            `json:"id,omitempty"`
	Request      *Request          `json:"request,omitempty"`
	Response     *Response         `json:"response,omitempty"`
	Conversation string            `json:"conversation,omitempty"`
	After        int64             `json:"after,omitempty"`
	Events       []json.RawMessage `json:"events,omitempty"`
	Tool         string            `json:"tool,omitempty"`
	Input        json.RawMessage   `json:"input,omitempty"`
	Caller       json.RawMessage   `json:"caller,omitempty"`
	OK           *bool             `json:"ok,omitempty"`
	Result       json.RawMessage   `json:"result,omitempty"`
	Error        string            `json:"error,omitempty"`
	Message      string            `json:"message,omitempty"`
}

// HelloConversation is a conversation as hello lists it.
type HelloConversation struct {
	ID            string `json:"id"`
	EventsThrough int64  `json:"events_through"`
	State         string `json:"state"`
}

// Hello is the first frame on a channel.
type Hello struct {
	Type          string              `json:"type"`
	Build         string              `json:"build"`
	AgentdBuild   string              `json:"agentd_build,omitempty"`
	Agentd        bool                `json:"agentd"`
	Conversations []HelloConversation `json:"conversations"`
}

// followBatch is the most events one events frame carries, and
// followCoalesce how long live events are gathered into one.
const (
	followBatch    = 500
	followCoalesce = 50 * time.Millisecond
	frameWriteWait = 30 * time.Second
)

// attachment is one attached channel.
type attachment struct {
	daemon *Daemon
	conn   net.Conn

	writeMu sync.Mutex

	mu      sync.Mutex
	follows map[string]context.CancelFunc
	waiting map[string]chan Frame

	closed chan struct{}
}

// write sends one frame, closing the connection when it can't.
func (a *attachment) write(frame any) error {
	data, err := json.Marshal(frame)
	if err != nil {
		return err
	}

	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	a.conn.SetWriteDeadline(time.Now().Add(frameWriteWait))
	if _, err := a.conn.Write(append(data, '\n')); err != nil {
		a.conn.Close()
		return err
	}

	return nil
}

// hello is the daemon's hello: its build and its conversations.
func (d *Daemon) hello() Hello {
	statuses := d.statuses()
	hello := Hello{Type: FrameHello, Build: d.version, Agentd: true, Conversations: make([]HelloConversation, 0, len(statuses))}
	for _, status := range statuses {
		hello.Conversations = append(hello.Conversations, HelloConversation{ID: status.ID, EventsThrough: status.LastEvent, State: status.State})
	}

	return hello
}

// serveAttach serves a channel's connection until it closes.
func (d *Daemon) serveAttach(conn net.Conn, reader *bufio.Reader) {
	a := &attachment{daemon: d, conn: conn, follows: map[string]context.CancelFunc{}, waiting: map[string]chan Frame{}, closed: make(chan struct{})}

	d.attachMu.Lock()
	d.attachments = append(d.attachments, a)
	d.attachMu.Unlock()
	defer func() {
		d.attachMu.Lock()
		for i, other := range d.attachments {
			if other == a {
				d.attachments = append(d.attachments[:i:i], d.attachments[i+1:]...)
				break
			}
		}
		d.attachMu.Unlock()

		a.mu.Lock()
		for _, cancel := range a.follows {
			cancel()
		}
		a.follows = map[string]context.CancelFunc{}
		a.mu.Unlock()
		close(a.closed)
		conn.Close()
	}()

	ctx, cancel := context.WithCancel(d.context())
	defer cancel()
	go func() {
		select {
		case <-ctx.Done():
			conn.Close()
		case <-a.closed:
		}
	}()

	if a.write(d.hello()) != nil {
		return
	}

	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			a.take(ctx, line)
		}
		if err != nil {
			return
		}
	}
}

// take acts on one frame from the channel.
func (a *attachment) take(ctx context.Context, line []byte) {
	var frame Frame
	if err := json.Unmarshal(line, &frame); err != nil {
		a.write(map[string]any{"type": FrameError, "message": "The frame isn't valid JSON."})
		return
	}

	switch frame.Type {
	case FrameCommand:
		if frame.Request == nil {
			a.write(map[string]any{"type": FrameResult, "id": frame.ID, "response": failure(&Error{Code: CodeInvalidRequest, Message: "A command frame needs a request."})})
			return
		}
		go func() {
			response := a.daemon.handle(*frame.Request)
			a.write(map[string]any{"type": FrameResult, "id": frame.ID, "response": response})
		}()

	case FrameFollow:
		if !conversationIDPattern.MatchString(frame.Conversation) {
			a.write(map[string]any{"type": FrameError, "message": "follow needs a conversation's id."})
			return
		}
		a.follow(ctx, frame.Conversation, frame.After)

	case FrameUnfollow:
		a.mu.Lock()
		if cancel := a.follows[frame.Conversation]; cancel != nil {
			cancel()
			delete(a.follows, frame.Conversation)
		}
		a.mu.Unlock()

	case FrameToolResult:
		a.mu.Lock()
		waiting := a.waiting[frame.ID]
		delete(a.waiting, frame.ID)
		a.mu.Unlock()
		if waiting != nil {
			waiting <- frame
		}

	case FramePing:
		a.write(map[string]any{"type": FramePong})

	default:
		a.write(map[string]any{"type": FrameError, "message": fmt.Sprintf("There's no frame type %q.", frame.Type)})
	}
}

// follow sends the conversation's events after after, then each as it's
// written, until unfollowed. Following it again starts afresh.
func (a *attachment) follow(ctx context.Context, conversation string, after int64) {
	ctx, cancel := context.WithCancel(ctx)
	a.mu.Lock()
	if previous := a.follows[conversation]; previous != nil {
		previous()
	}
	a.follows[conversation] = cancel
	a.mu.Unlock()

	go a.runFollow(ctx, conversation, after)
}

func (a *attachment) runFollow(ctx context.Context, id string, after int64) {
	for ctx.Err() == nil {
		d := a.daemon
		d.mu.Lock()
		c := d.conversations[id]
		d.mu.Unlock()
		if c == nil {
			a.write(map[string]any{"type": FrameError, "conversation": id, "message": fmt.Sprintf("There's no conversation %s in this sandbox.", id)})
			return
		}

		sub, last := c.log.subscribe(4096)
		path := filepath.Join(c.dir, "events.jsonl")
		for after < last && ctx.Err() == nil {
			batch, err := readRange(path, after, last, followBatch)
			if err != nil || len(batch) == 0 {
				break
			}
			if a.sendEvents(id, batch) != nil {
				c.log.unsubscribe(sub)
				return
			}
			after = eventID(batch[len(batch)-1])
		}
		after = max(after, last)

		lost := a.live(ctx, id, sub, &after)
		c.log.unsubscribe(sub)
		if !lost {
			return
		}
		// Too slow to keep up, or the log closed: read on from the file.
		select {
		case <-ctx.Done():
			return
		case <-time.After(followCoalesce):
		}
	}
}

// live sends events as they're written, gathered for a moment into one
// frame. It says whether it stopped because the subscription was dropped.
func (a *attachment) live(ctx context.Context, id string, sub *subscriber, after *int64) bool {
	for {
		var first Event
		var ok bool
		select {
		case <-ctx.Done():
			return false
		case first, ok = <-sub.events:
			if !ok {
				return true
			}
		}

		batch := []Event{first}
		timer := time.NewTimer(followCoalesce)
		closed := false
	gather:
		for len(batch) < followBatch {
			select {
			case event, ok := <-sub.events:
				if !ok {
					closed = true
					break gather
				}
				batch = append(batch, event)
			case <-timer.C:
				break gather
			case <-ctx.Done():
				break gather
			}
		}
		timer.Stop()

		var raw []json.RawMessage
		for _, event := range batch {
			if event.ID <= *after {
				continue
			}
			data, err := json.Marshal(event)
			if err != nil {
				continue
			}
			raw = append(raw, data)
			*after = event.ID
		}
		if len(raw) > 0 && a.sendEvents(id, raw) != nil {
			return false
		}
		if closed {
			return true
		}
	}
}

func (a *attachment) sendEvents(conversation string, events []json.RawMessage) error {
	return a.write(map[string]any{"type": FrameEvents, "conversation": conversation, "events": events})
}

// eventID is an event's number, read from its JSON.
func eventID(raw json.RawMessage) int64 {
	var header eventHeader
	json.Unmarshal(raw, &header)

	return header.ID
}

// latestAttachment is the channel attached last, or nil.
func (d *Daemon) latestAttachment() *attachment {
	d.attachMu.Lock()
	defer d.attachMu.Unlock()

	if len(d.attachments) == 0 {
		return nil
	}

	return d.attachments[len(d.attachments)-1]
}

// toolCall has the host run one of its agent tools, through the channel
// attached last, and waits for its answer.
func (d *Daemon) toolCall(request Request) Response {
	if request.Tool == "" {
		return failure(&Error{Code: CodeInvalidRequest, Message: "tool_call needs a tool."})
	}
	a := d.latestAttachment()
	if a == nil {
		return failure(&Error{Code: CodeNotConnected, Message: "lewdev isn't connected."})
	}

	id := newID("call")
	answer := make(chan Frame, 1)
	a.mu.Lock()
	a.waiting[id] = answer
	a.mu.Unlock()
	forget := func() {
		a.mu.Lock()
		delete(a.waiting, id)
		a.mu.Unlock()
	}

	input := request.Input
	if len(input) == 0 {
		input = json.RawMessage(`{}`)
	}
	caller := request.Caller
	if len(caller) == 0 {
		caller = json.RawMessage(`{}`)
	}
	if err := a.write(map[string]any{"type": FrameToolCall, "id": id, "tool": request.Tool, "input": input, "caller": caller}); err != nil {
		forget()
		return failure(&Error{Code: CodeNotConnected, Message: "lewdev isn't connected."})
	}

	timeout := d.config.ToolCallTimeout
	if timeout <= 0 {
		timeout = DefaultToolCallTimeout
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case frame := <-answer:
		if frame.OK == nil || !*frame.OK {
			message := frame.Error
			if message == "" {
				message = "lewdev couldn't run " + request.Tool + "."
			}
			return failure(&Error{Code: CodeToolFailed, Message: message})
		}
		result := frame.Result
		if len(result) == 0 {
			result = json.RawMessage(`null`)
		}
		return Response{OK: true, Result: result}
	case <-a.closed:
		forget()
		return failure(&Error{Code: CodeDisconnected, Message: "lewdev disconnected before answering; the call may or may not have run."})
	case <-timer.C:
		forget()
		return failure(&Error{Code: CodeToolTimeout, Message: fmt.Sprintf("lewdev didn't answer within %s.", timeout)})
	}
}

// prepare makes sure an agent can run, and answers with its status.
func (d *Daemon) prepare(request Request) Response {
	if request.Spec == nil {
		return failure(&Error{Code: CodeInvalidRequest, Message: "prepare needs a spec."})
	}
	status := prepare.Run(d.context(), prepare.Options{
		LibDir:    d.config.LibDir,
		StatusDir: d.config.PrepareDir,
		Environ:   withEnvFile(d.environ(), d.config.EnvFile),
	}, *request.Spec)
	if status.State != prepare.StateReady {
		return Response{Error: &Error{Code: CodePrepareFailed, Message: status.Error}, Prepare: &status}
	}

	return Response{OK: true, Prepare: &status}
}

// lockFile takes the file's lock for as long as the daemon runs, or answers
// ErrAlreadyRunning while another daemon holds it.
func lockFile(path string) (func(), error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, ErrAlreadyRunning
		}
		return nil, err
	}

	return func() {
		syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
		file.Close()
	}, nil
}

// PrepareOptions are what `lewdev-sandbox prepare` installs with, outside
// the daemon: the config's directories, and the login shell's environment
// with the host's credentials.
func (cfg Config) PrepareOptions() prepare.Options {
	return prepare.Options{LibDir: cfg.LibDir, StatusDir: cfg.PrepareDir, Environ: withEnvFile(loginEnvironment(), cfg.EnvFile)}
}
