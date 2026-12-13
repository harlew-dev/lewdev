package agentd

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// Event types, in lewdev's own words. See the app's docs/acp.md, "Events".
const (
	EventStarted         = "started"
	EventText            = "text"
	EventReasoning       = "reasoning"
	EventToolCall        = "tool_call"
	EventToolOutput      = "tool_output"
	EventPlan            = "plan"
	EventApprovalRequest = "approval_request"
	EventQuestion        = "question"
	EventAnswered        = "answered"
	EventTitle           = "title"
	EventMode            = "mode"
	EventCommands        = "commands"
	EventUsage           = "usage"
	EventTask            = "task"
	EventFinished        = "finished"
	EventError           = "error"
	EventRaw             = "raw"
)

// EventTypes are every event type, in the order the docs list them.
var EventTypes = []string{EventStarted, EventText, EventReasoning, EventToolCall, EventToolOutput, EventPlan, EventApprovalRequest, EventQuestion, EventAnswered, EventTitle, EventMode, EventCommands, EventUsage, EventTask, EventFinished, EventError, EventRaw}

// Event is one line of a conversation's log. Every event has its number in
// the conversation, its type, when it happened, and the turn it belongs to;
// the rest depends on its type.
type Event struct {
	ID      int64
	Type    string
	At      time.Time
	Turn    int
	Message string
	Fields  map[string]any
}

// MarshalJSON writes the event's fields beside the ones every event has.
func (e Event) MarshalJSON() ([]byte, error) {
	out := make(map[string]any, len(e.Fields)+5)
	for key, value := range e.Fields {
		out[key] = value
	}
	out["id"] = e.ID
	out["type"] = e.Type
	out["at"] = e.At.UTC().Truncate(time.Millisecond)
	out["turn"] = e.Turn
	if e.Message != "" {
		out["message"] = e.Message
	}

	return json.Marshal(out)
}

// eventHeader is what's read back from a line to find events.
type eventHeader struct {
	ID      int64  `json:"id"`
	Type    string `json:"type"`
	Turn    int    `json:"turn"`
	Message string `json:"message"`
}

// eventLog appends a conversation's events to its JSONL file, and hands
// each to its subscribers as it's written.
type eventLog struct {
	mu          sync.Mutex
	file        *os.File
	lastID      int64
	subscribers map[*subscriber]struct{}
}

// subscriber takes a log's events as they're written. Its channel is never
// allowed to block the log: a subscriber too slow to keep up is dropped,
// with lost set, and reads the rest from the file.
type subscriber struct {
	events chan Event
	lost   bool
}

// openEventLog opens the log at path, making it if need be. A line cut
// short, as when the daemon was killed mid-write, is dropped.
func openEventLog(path string) (*eventLog, error) {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}

	lastID, err := recoverLastID(file)
	if err != nil {
		file.Close()
		return nil, fmt.Errorf("reading %s: %w", path, err)
	}

	return &eventLog{file: file, lastID: lastID}, nil
}

// append numbers the event, writes it and returns it.
func (l *eventLog) append(event Event) (Event, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	event.ID = l.lastID + 1
	line, err := json.Marshal(event)
	if err != nil {
		return Event{}, err
	}
	if _, err := l.file.Write(append(line, '\n')); err != nil {
		return Event{}, err
	}
	l.lastID = event.ID
	for s := range l.subscribers {
		select {
		case s.events <- event:
		default:
			s.lost = true
			close(s.events)
			delete(l.subscribers, s)
		}
	}

	return event, nil
}

// subscribe returns a subscriber for the events written from now on, and
// the number of the last one written before it.
func (l *eventLog) subscribe(buffer int) (*subscriber, int64) {
	l.mu.Lock()
	defer l.mu.Unlock()

	s := &subscriber{events: make(chan Event, buffer)}
	if l.subscribers == nil {
		l.subscribers = map[*subscriber]struct{}{}
	}
	l.subscribers[s] = struct{}{}

	return s, l.lastID
}

// unsubscribe stops handing events to s.
func (l *eventLog) unsubscribe(s *subscriber) {
	l.mu.Lock()
	defer l.mu.Unlock()

	if _, ok := l.subscribers[s]; ok {
		delete(l.subscribers, s)
		close(s.events)
	}
}

// readRange reads the log's events numbered after after and up to through,
// at most limit of them (zero for all).
func readRange(path string, after, through int64, limit int) ([]json.RawMessage, error) {
	file, err := os.Open(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	defer file.Close()

	var out []json.RawMessage
	reader := bufio.NewReader(file)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			var header eventHeader
			if json.Unmarshal(line, &header) == nil && header.ID > after && header.ID <= through {
				out = append(out, json.RawMessage(bytes.TrimSpace(line)))
				if limit > 0 && len(out) >= limit {
					return out, nil
				}
			}
		}
		if err != nil {
			return out, nil
		}
	}
}

// last returns the last event's number.
func (l *eventLog) last() int64 {
	l.mu.Lock()
	defer l.mu.Unlock()

	return l.lastID
}

func (l *eventLog) close() error {
	l.mu.Lock()
	for s := range l.subscribers {
		s.lost = true
		close(s.events)
		delete(l.subscribers, s)
	}
	l.mu.Unlock()

	return l.file.Close()
}

// recoverLastID returns the number of the file's last whole line, after
// cutting off a partial line at its end.
func recoverLastID(file *os.File) (int64, error) {
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}

	const chunk = 64 << 10
	var tail []byte
	position := info.Size()
	for position > 0 {
		size := int64(chunk)
		if position < size {
			size = position
		}
		position -= size
		buffer := make([]byte, size)
		if _, err := file.ReadAt(buffer, position); err != nil {
			return 0, err
		}
		tail = append(buffer, tail...)

		end := bytes.LastIndexByte(tail, '\n')
		if end < 0 {
			continue
		}
		start := bytes.LastIndexByte(tail[:end], '\n')
		if start < 0 && position > 0 {
			continue
		}

		if whole := position + int64(end) + 1; whole < info.Size() {
			if err := file.Truncate(whole); err != nil {
				return 0, err
			}
		}

		var header eventHeader
		if err := json.Unmarshal(tail[start+1:end], &header); err != nil {
			return 0, err
		}
		return header.ID, nil
	}

	// No whole line at all: whatever is there was cut short.
	if info.Size() > 0 {
		if err := file.Truncate(0); err != nil {
			return 0, err
		}
	}

	return 0, nil
}

// FollowOptions choose what Follow prints.
type FollowOptions struct {
	// After skips events up to this number.
	After int64

	// Turn prints only this turn's events, and stops after its finished
	// event. Zero prints every turn.
	Turn int

	// Message, without a Turn, prints only the events of the turn this
	// message has, once its first event shows which, as for a queued
	// prompt that hasn't started.
	Message string

	// Follow waits for new events at the end of the log, until IdleExit
	// passes without one; or, while StillOpen says the turn followed is
	// still open, as while it waits on an approval or runs a long silent
	// command, until OpenIdleExit does.
	Follow       bool
	IdleExit     time.Duration
	StillOpen    func() bool
	OpenIdleExit time.Duration

	// Poll is how often a followed log is checked for new lines.
	Poll time.Duration
}

// Follow copies the events in the log at path, one JSON object per line,
// to w.
func Follow(ctx context.Context, path string, options FollowOptions, w io.Writer) error {
	if options.Poll <= 0 {
		options.Poll = 200 * time.Millisecond
	}
	lastSeen := time.Now()
	var openCheckedAt time.Time
	isOpen := false
	idle := func() bool {
		if !options.Follow {
			return true
		}
		quiet := time.Since(lastSeen)
		if options.IdleExit <= 0 || quiet < options.IdleExit {
			return false
		}
		if options.StillOpen == nil || (options.OpenIdleExit > 0 && quiet >= options.OpenIdleExit) {
			return true
		}
		// Read again every few seconds, not every poll.
		if time.Since(openCheckedAt) >= openCheckInterval {
			isOpen = options.StillOpen()
			openCheckedAt = time.Now()
		}

		return !isOpen
	}

	var file *os.File
	for file == nil {
		opened, err := os.Open(path)
		switch {
		case err == nil:
			file = opened
		case errors.Is(err, fs.ErrNotExist) && !idle():
			if err := sleep(ctx, options.Poll); err != nil {
				return err
			}
		default:
			return err
		}
	}
	defer file.Close()

	reader := bufio.NewReader(file)
	out := bufio.NewWriter(w)
	defer out.Flush()

	var partial []byte
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil && !errors.Is(err, io.EOF) {
			return err
		}
		if errors.Is(err, io.EOF) {
			partial = append(partial, line...)
			if flushErr := out.Flush(); flushErr != nil {
				return flushErr
			}
			if idle() {
				return nil
			}
			if err := sleep(ctx, options.Poll); err != nil {
				return err
			}
			continue
		}
		if len(partial) > 0 {
			line = append(partial, line...)
			partial = nil
		}

		lastSeen = time.Now()
		var header eventHeader
		if json.Unmarshal(line, &header) != nil || header.ID <= options.After {
			continue
		}
		if options.Turn == 0 && options.Message != "" {
			if header.Message != options.Message {
				continue
			}
			options.Turn = header.Turn
		}
		if options.Turn != 0 && header.Turn != options.Turn {
			continue
		}
		if _, err := out.Write(line); err != nil {
			return err
		}
		if options.Turn != 0 && header.Type == EventFinished {
			return nil
		}
	}
}

// openCheckInterval is how often a quiet turn is checked to be still open.
var openCheckInterval = 5 * time.Second

// TurnOpen says whether the conversation in dir has the turn open, as its
// conversation.json records.
func TurnOpen(dir string, turn int) bool {
	data, err := os.ReadFile(filepath.Join(dir, "conversation.json"))
	if err != nil {
		return false
	}
	var meta conversationMeta

	return json.Unmarshal(data, &meta) == nil && meta.OpenTurn == turn
}

// MessageOpen says whether the conversation in dir has the message's turn
// open, or the message queued, as its conversation.json records.
func MessageOpen(dir, message string) bool {
	data, err := os.ReadFile(filepath.Join(dir, "conversation.json"))
	if err != nil {
		return false
	}
	var meta conversationMeta
	if json.Unmarshal(data, &meta) != nil {
		return false
	}

	return meta.OpenMessage == message || slices.ContainsFunc(meta.Queue, func(item queuedPrompt) bool { return item.Message == message })
}

func sleep(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()

	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
