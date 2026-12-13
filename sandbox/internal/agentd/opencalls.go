package agentd

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"time"
)

// toolCallUnreported is the status of a tool call whose turn ended without
// the agent saying how the call ended, as with a command Codex left running.
// It may still be running.
const toolCallUnreported = "unreported"

// openCalls keeps the last reported state of each of the open turn's tool
// calls, in the order they were made, from the events written, so a turn
// that ends can report the calls the agent never said had ended. It's fed
// from the log as the daemon starts, so it holds after a restart.
type openCalls struct {
	turn  int
	order []string
	state map[string]map[string]any
}

func newOpenCalls() *openCalls {
	return &openCalls{state: map[string]map[string]any{}}
}

// feed takes the conversation's next event.
func (o *openCalls) feed(event Event) {
	switch event.Type {
	case EventStarted:
		o.turn = event.Turn
		o.order = nil
		o.state = map[string]map[string]any{}
	case EventToolCall:
		if event.Turn != o.turn {
			return
		}
		id, _ := event.Fields["call_id"].(string)
		if _, seen := o.state[id]; !seen {
			o.order = append(o.order, id)
		}
		o.state[id] = deepClone(event.Fields)
	case EventFinished:
		if event.Turn == o.turn {
			o.order = nil
			o.state = map[string]map[string]any{}
		}
	}
}

// open is the state of each of the turn's tool calls the agent hasn't said
// has ended, in the order they were made.
func (o *openCalls) open(turn int) []map[string]any {
	if turn != o.turn {
		return nil
	}
	var calls []map[string]any
	for _, id := range o.order {
		call := o.state[id]
		status, _ := call["status"].(string)
		if status == "" || status == "pending" || status == "in_progress" {
			calls = append(calls, deepClone(call))
		}
	}

	return calls
}

// replay feeds the tracker the conversation's log, as the daemon starts
// again.
func (c *conversation) replay() error {
	file, err := os.Open(c.log.file.Name())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	defer file.Close()

	reader := bufio.NewReader(file)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 && line[len(line)-1] == '\n' {
			if event, ok := parseEvent(line); ok {
				c.openCalls.feed(event)
			}
		}
		if err != nil {
			break
		}
	}

	return nil
}

// parseEvent reads a line of the log back into an event.
func parseEvent(line []byte) (Event, bool) {
	var fields map[string]any
	if json.Unmarshal(line, &fields) != nil {
		return Event{}, false
	}

	var header struct {
		ID      int64     `json:"id"`
		Type    string    `json:"type"`
		At      time.Time `json:"at"`
		Turn    int       `json:"turn"`
		Message string    `json:"message"`
	}
	if json.Unmarshal(line, &header) != nil {
		return Event{}, false
	}
	for _, key := range []string{"id", "type", "at", "turn", "message"} {
		delete(fields, key)
	}

	return Event{ID: header.ID, Type: header.Type, At: header.At, Turn: header.Turn, Message: header.Message, Fields: fields}, true
}

// deepClone copies decoded JSON, so changes to the copy leave the original
// alone.
func deepClone(fields map[string]any) map[string]any {
	encoded, err := json.Marshal(fields)
	if err != nil {
		return fields
	}
	var clone map[string]any
	if json.Unmarshal(encoded, &clone) != nil {
		return fields
	}

	return clone
}
