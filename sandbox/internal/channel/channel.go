// Package channel is lewdev-sandbox channel: the host's one long-lived
// connection to the sandbox, which it runs through AerolVM's execStream.
// It carries newline-delimited JSON frames between its stdin and stdout and
// the daemon's socket, where it attaches (see agentd's attach.go), and
// serves the outbox itself, so that works while the daemon doesn't run.
//
// Stdout carries frames only; anything else goes to stderr.
package channel

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"sync"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/agentd"
	"github.com/harlew-dev/lewdev/sandbox/internal/tools"
)

// Frame types the channel serves itself.
const (
	FrameOutboxRead = "outbox.read"
	FrameOutbox     = "outbox"
	FrameOutboxAck  = "outbox.ack"
)

// attachTimeout bounds attaching to the daemon.
const attachTimeout = 10 * time.Second

// Options are what a channel connects.
type Options struct {
	Socket string
	Outbox string
	Build  string
	In     io.Reader
	Out    io.Writer
	Logger *slog.Logger
}

// downFrame is a frame from the host, as far as the channel reads it.
type downFrame struct {
	Type         string   `json:"type"`
	ID           string   `json:"id"`
	Conversation string   `json:"conversation"`
	After        int64    `json:"after"`
	IDs          []string `json:"ids"`
}

type channel struct {
	options Options

	writeMu sync.Mutex
	out     *bufio.Writer

	mu       sync.Mutex
	daemon   *daemonConn
	follows  map[string]int64 // conversation → last event sent up
	inflight map[string]bool  // commands sent to the daemon, unanswered
}

// daemonConn is an attachment to the daemon.
type daemonConn struct {
	conn    net.Conn
	writeMu sync.Mutex
}

func (d *daemonConn) send(line []byte) error {
	d.writeMu.Lock()
	defer d.writeMu.Unlock()
	d.conn.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if len(line) == 0 || line[len(line)-1] != '\n' {
		line = append(line, '\n')
	}
	_, err := d.conn.Write(line)

	return err
}

// Run relays frames until In ends or ctx does.
func Run(ctx context.Context, options Options) error {
	if options.Logger == nil {
		options.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	c := &channel{options: options, out: bufio.NewWriter(options.Out), follows: map[string]int64{}, inflight: map[string]bool{}}

	hello := agentd.Hello{Type: agentd.FrameHello, Build: options.Build, Conversations: []agentd.HelloConversation{}}
	if d, daemonHello, err := c.attach(ctx); err == nil {
		hello.Agentd = true
		hello.AgentdBuild = daemonHello.Build
		if daemonHello.Conversations != nil {
			hello.Conversations = daemonHello.Conversations
		}
		c.mu.Lock()
		c.daemon = d
		c.mu.Unlock()
	} else if !errors.Is(err, agentd.ErrNotRunning) {
		options.Logger.Warn("attaching to agentd", "error", err)
	}
	if err := c.write(hello); err != nil {
		return err
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer func() {
		c.mu.Lock()
		if c.daemon != nil {
			c.daemon.conn.Close()
		}
		c.mu.Unlock()
	}()

	lines := make(chan []byte)
	readErr := make(chan error, 1)
	go func() {
		reader := bufio.NewReaderSize(options.In, 64<<10)
		for {
			line, err := reader.ReadBytes('\n')
			if len(line) > 0 {
				select {
				case lines <- line:
				case <-ctx.Done():
					return
				}
			}
			if err != nil {
				if errors.Is(err, io.EOF) {
					err = nil
				}
				readErr <- err
				return
			}
		}
	}()

	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-readErr:
			return err
		case line := <-lines:
			c.take(ctx, line)
		}
	}
}

// attach connects to the daemon and reads its hello, and starts relaying
// what it sends up.
func (c *channel) attach(ctx context.Context) (*daemonConn, agentd.Hello, error) {
	ctx, cancel := context.WithTimeout(ctx, attachTimeout)
	defer cancel()

	conn, err := agentd.Dial(ctx, c.options.Socket)
	if err != nil {
		return nil, agentd.Hello{}, err
	}
	conn.SetDeadline(time.Now().Add(attachTimeout))
	if _, err := conn.Write([]byte(`{"command":"attach"}` + "\n")); err != nil {
		conn.Close()
		return nil, agentd.Hello{}, err
	}
	reader := bufio.NewReaderSize(conn, 64<<10)
	line, err := reader.ReadBytes('\n')
	if err != nil {
		conn.Close()
		return nil, agentd.Hello{}, fmt.Errorf("reading agentd's hello: %w", err)
	}
	var hello agentd.Hello
	if err := json.Unmarshal(line, &hello); err != nil || hello.Type != agentd.FrameHello {
		conn.Close()
		return nil, agentd.Hello{}, errors.New("agentd didn't say hello")
	}
	conn.SetDeadline(time.Time{})

	d := &daemonConn{conn: conn}
	go c.relayUp(d, reader)

	return d, hello, nil
}

// relayUp sends the daemon's frames up until it goes, then answers the
// commands it left unanswered.
func (c *channel) relayUp(d *daemonConn, reader *bufio.Reader) {
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			c.fromDaemon(line)
		}
		if err != nil {
			break
		}
	}

	c.mu.Lock()
	if c.daemon == d {
		c.daemon = nil
	}
	unanswered := c.inflight
	c.inflight = map[string]bool{}
	c.mu.Unlock()
	d.conn.Close()

	for id := range unanswered {
		c.write(notRunningResult(id, "lewdev-sandbox's daemon stopped before answering."))
	}
}

// fromDaemon passes one of the daemon's frames up, noting what it answers
// and how far each followed conversation has got.
func (c *channel) fromDaemon(line []byte) {
	var frame struct {
		Type         string            `json:"type"`
		ID           string            `json:"id"`
		Conversation string            `json:"conversation"`
		Events       []json.RawMessage `json:"events"`
	}
	if json.Unmarshal(line, &frame) != nil {
		return
	}

	c.mu.Lock()
	switch frame.Type {
	case agentd.FrameHello:
		c.mu.Unlock()
		return
	case agentd.FrameResult:
		delete(c.inflight, frame.ID)
	case agentd.FrameEvents:
		if len(frame.Events) > 0 {
			var header struct {
				ID int64 `json:"id"`
			}
			if json.Unmarshal(frame.Events[len(frame.Events)-1], &header) == nil {
				if _, following := c.follows[frame.Conversation]; following {
					c.follows[frame.Conversation] = header.ID
				}
			}
		}
	}
	c.mu.Unlock()

	c.writeRaw(line)
}

// connected is the daemon's connection, attaching again if it went, as
// when the host started it after the channel.
func (c *channel) connected(ctx context.Context) *daemonConn {
	c.mu.Lock()
	d := c.daemon
	c.mu.Unlock()
	if d != nil {
		return d
	}

	d, _, err := c.attach(ctx)
	if err != nil {
		return nil
	}
	c.mu.Lock()
	if c.daemon != nil {
		// Another frame attached first.
		c.mu.Unlock()
		d.conn.Close()
		return c.connected(ctx)
	}
	c.daemon = d
	follows := make(map[string]int64, len(c.follows))
	for conversation, after := range c.follows {
		follows[conversation] = after
	}
	c.mu.Unlock()

	// Carry on with what was followed from where it got to.
	for conversation, after := range follows {
		frame, _ := json.Marshal(map[string]any{"type": agentd.FrameFollow, "conversation": conversation, "after": after})
		d.send(frame)
	}

	return d
}

// take acts on one frame from the host.
func (c *channel) take(ctx context.Context, line []byte) {
	if len(trimSpace(line)) == 0 {
		return
	}
	var frame downFrame
	if err := json.Unmarshal(line, &frame); err != nil {
		c.write(map[string]any{"type": agentd.FrameError, "message": "The frame isn't valid JSON."})
		return
	}

	switch frame.Type {
	case agentd.FramePing:
		c.write(map[string]any{"type": agentd.FramePong})

	case FrameOutboxRead:
		entries, err := tools.Outbox(c.options.Outbox).Read()
		if err != nil {
			c.write(map[string]any{"type": agentd.FrameError, "message": "Reading the outbox: " + err.Error()})
			return
		}
		c.write(map[string]any{"type": FrameOutbox, "entries": entries})

	case FrameOutboxAck:
		if err := tools.Outbox(c.options.Outbox).Ack(frame.IDs); err != nil {
			c.write(map[string]any{"type": agentd.FrameError, "message": "Acknowledging the outbox: " + err.Error()})
		}

	case agentd.FrameCommand:
		d := c.connected(ctx)
		if d == nil {
			c.write(notRunningResult(frame.ID, "lewdev-sandbox's daemon isn't running."))
			return
		}
		c.mu.Lock()
		c.inflight[frame.ID] = true
		c.mu.Unlock()
		if err := d.send(line); err != nil {
			c.mu.Lock()
			delete(c.inflight, frame.ID)
			c.mu.Unlock()
			c.write(notRunningResult(frame.ID, "lewdev-sandbox's daemon isn't running."))
		}

	case agentd.FrameFollow:
		d := c.connected(ctx)
		c.mu.Lock()
		c.follows[frame.Conversation] = frame.After
		c.mu.Unlock()
		if d == nil || d.send(line) != nil {
			c.write(map[string]any{"type": agentd.FrameError, "conversation": frame.Conversation, "code": agentd.CodeNotRunning, "message": "lewdev-sandbox's daemon isn't running; the conversation is followed once it is."})
		}

	case agentd.FrameUnfollow:
		c.mu.Lock()
		delete(c.follows, frame.Conversation)
		d := c.daemon
		c.mu.Unlock()
		if d != nil {
			d.send(line)
		}

	case agentd.FrameToolResult:
		c.mu.Lock()
		d := c.daemon
		c.mu.Unlock()
		if d == nil || d.send(line) != nil {
			c.write(map[string]any{"type": agentd.FrameError, "id": frame.ID, "message": "lewdev-sandbox's daemon went before the tool's result reached it."})
		}

	default:
		c.write(map[string]any{"type": agentd.FrameError, "message": fmt.Sprintf("There's no frame type %q.", frame.Type)})
	}
}

func notRunningResult(id, message string) map[string]any {
	return map[string]any{"type": agentd.FrameResult, "id": id, "response": agentd.Response{Error: &agentd.Error{Code: agentd.CodeNotRunning, Message: message}}}
}

func (c *channel) write(frame any) error {
	data, err := json.Marshal(frame)
	if err != nil {
		return err
	}

	return c.writeRaw(append(data, '\n'))
}

func (c *channel) writeRaw(line []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	if _, err := c.out.Write(line); err != nil {
		return err
	}

	return c.out.Flush()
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
