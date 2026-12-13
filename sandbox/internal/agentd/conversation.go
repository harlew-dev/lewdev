package agentd

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"
)

// Turn origins: a prompt the host sent, or the agent's own, as when
// Claude reports on work it left running in the background. A turn of the
// agent's own that answered a message from another session ends as a peer's.
const (
	originPrompt = "prompt"
	originAgent  = "agent"
	originPeer   = "peer"
)

// Defaults for what a conversation's first prompt leaves out.
const (
	defaultDirectory    = "/root/workspace"
	defaultOnUnanswered = "deny"
)

// Timeouts for talking to an adapter.
const (
	adapterStartTimeout   = time.Minute
	adapterSessionTimeout = 2 * time.Minute
	adapterSettingTimeout = 30 * time.Second
	adapterSteerTimeout   = 30 * time.Second
	adapterStopGrace      = 5 * time.Second
)

// steerMethod is the ACP extension both adapters take to send a prompt into
// the turn that's running, rather than after it. They advertise it in
// initialize's _meta.steering.
const steerMethod = "_session/steering"

// stopReasonSteered ends the part of a turn before a prompt steered into it.
const stopReasonSteered = "steered"

// conversationMeta is what's kept of a conversation in its directory, so a
// restarted daemon carries on with it. Instructions are for the end of the
// agent's system prompt, each time its session is opened.
type conversationMeta struct {
	ID             string    `json:"id"`
	Agent          string    `json:"agent"`
	AgentSessionID string    `json:"agent_session_id,omitempty"`
	Directory      string    `json:"directory"`
	Instructions   string    `json:"instructions,omitempty"`
	Model          string    `json:"model,omitempty"`
	Mode           string    `json:"mode"`
	Effort         string    `json:"effort,omitempty"`
	Fast           *bool     `json:"fast,omitempty"`
	OnUnanswered   string    `json:"on_unanswered"`
	Title          string    `json:"title,omitempty"`
	Turns          int       `json:"turns"`
	OpenTurn       int       `json:"open_turn,omitempty"`
	OpenMessage    string    `json:"open_message,omitempty"`
	CreatedAt      time.Time `json:"created_at"`

	// Queue holds the prompts sent while a turn ran, oldest first, each to
	// start once the turns before it have ended.
	Queue []queuedPrompt `json:"queue,omitempty"`

	// ReplyTimeoutSeconds is how long its approvals and questions wait, or
	// zero for the daemon's default.
	ReplyTimeoutSeconds int `json:"reply_timeout_seconds,omitempty"`

	// Worktree is the conversation's own git worktree, when its first
	// prompt asked for one; Directory is then in it.
	Worktree *worktreeMeta `json:"worktree,omitempty"`
}

// queuedPrompt is a prompt waiting for the turns before it, with the
// settings it was sent with, which apply from its own turn on, and the
// output schema its own turn answers in, if any.
type queuedPrompt struct {
	Message      string          `json:"message"`
	Prompt       []any           `json:"prompt"`
	Model        string          `json:"model,omitempty"`
	Mode         string          `json:"mode,omitempty"`
	Effort       string          `json:"effort,omitempty"`
	Fast         *bool           `json:"fast,omitempty"`
	OnUnanswered string          `json:"on_unanswered,omitempty"`
	OutputSchema json.RawMessage `json:"output_schema,omitempty"`
}

func (q queuedPrompt) settings() Request {
	return Request{Model: q.Model, Mode: q.Mode, Effort: q.Effort, Fast: q.Fast, OnUnanswered: q.OnUnanswered}
}

// promptResult is how a prompt was taken: as a turn of its own, queued, or
// steered into the running turn, whose part after it is turn.
type promptResult struct {
	turn    int
	queued  bool
	steered bool
}

// conversation is one agent session and its log. Its adapter runs while it
// has a turn, and a while after.
type conversation struct {
	daemon *Daemon
	dir    string
	log    *eventLog

	mu           sync.Mutex
	meta         conversationMeta
	adapter      *adapter
	starting     bool
	turn         *turn
	pending      map[string]*pendingRequest
	calls        map[string]map[string]any
	callsSent    map[string]string
	background   map[string]bool
	tasks        map[string]*Task
	endedTasks   map[string]bool
	taskOrder    int
	commands     string
	lastActivity time.Time
	idle         *time.Timer

	// steering counts the prompts sent into the running turn that the
	// adapter hasn't answered for yet; runs numbers the prompts sent to the
	// adapter. closing stops queued prompts starting as the adapter stops.
	steering int
	runs     int
	closing  bool

	// openCalls tracks the open turn's tool calls, as they were last
	// reported.
	openCalls *openCalls
}

// turn is the turn in progress.
type turn struct {
	number  int
	message string
	origin  string
	// sender is who sent the message from another session that a turn of
	// the agent's own answered, once Claude says so as the turn ends.
	sender string
	// cost is what the turn has cost so far: its share of the adapter's
	// running total.
	cost  map[string]any
	quiet *time.Timer
	// run is the prompt sent to the adapter that the turn answers, which a
	// steered prompt's turn shares with the turn it carries on from. A turn
	// with none ends when the agent goes quiet. earlier are the messages of
	// the turns it carries on from.
	run     int
	earlier []string

	// outputSchema is the JSON Schema the turn's answer is to match, which
	// a steered prompt's turn carries on with. output is the answer, once
	// the agent has given it; Codex's is its last message, the text of
	// lastMessage so far.
	outputSchema json.RawMessage
	output       json.RawMessage
	outputFailed string
	lastMessage  string
	lastText     strings.Builder
}

// pendingRequest is an approval or question waiting for an answer.
type pendingRequest struct {
	id      string
	rpcID   json.RawMessage
	adapter *adapter
	kind    string
	options []permissionOption
	timer   *time.Timer
}

// permissionOption is one way to answer an approval.
type permissionOption struct {
	ID   string `json:"optionId"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

// adapter is a running adapter process.
type adapter struct {
	cmd       *exec.Cmd
	rpc       *rpcConn
	stdin     io.WriteCloser
	logPath   string
	sessionID string
	settings  map[string]string // guarded by the conversation's mu
	// costTotal is the session's cost so far as the adapter last reported
	// it: Claude's is a running total since the adapter started, not the
	// turn's. Guarded by the conversation's mu.
	costTotal float64
	// steerable is whether the adapter takes prompts into a running turn.
	steerable bool
	// outputSchema is the output schema Claude's session was opened with,
	// compacted, or empty for none. Guarded by the conversation's mu.
	// codexProxy is whether Codex's adapter runs lewdev-sandbox as its codex,
	// which adds a turn's output schema; see codexproxy.go.
	outputSchema string
	codexProxy   bool
	// reportsTasks is whether the adapter has reported a background task,
	// which it then reports all of. Guarded by the conversation's mu.
	reportsTasks bool
	stopping     atomic.Bool
	exited       chan struct{}
}

// configOption is one of an adapter's settings, as it reports them.
type configOption struct {
	ID           string `json:"id"`
	CurrentValue any    `json:"currentValue"`
}

func newConversation(d *Daemon, meta conversationMeta) (*conversation, error) {
	dir := filepath.Join(d.config.Dir, meta.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	log, err := openEventLog(filepath.Join(dir, "events.jsonl"))
	if err != nil {
		return nil, err
	}

	c := newConversationState(d, dir, log, meta)
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.saveLocked(); err != nil {
		log.close()
		return nil, err
	}

	return c, nil
}

func newConversationState(d *Daemon, dir string, log *eventLog, meta conversationMeta) *conversation {
	return &conversation{
		daemon:     d,
		dir:        dir,
		log:        log,
		meta:       meta,
		pending:    map[string]*pendingRequest{},
		calls:      map[string]map[string]any{},
		callsSent:  map[string]string{},
		background: map[string]bool{},
		tasks:      map[string]*Task{},
		endedTasks: map[string]bool{},
		openCalls:  newOpenCalls(),
	}
}

// loadConversation reads a conversation the daemon kept before it
// restarted. A turn it left open was cut short, as by the sandbox stopping.
func loadConversation(d *Daemon, dir string) (*conversation, error) {
	data, err := os.ReadFile(filepath.Join(dir, "conversation.json"))
	if err != nil {
		return nil, err
	}
	var meta conversationMeta
	if err := json.Unmarshal(data, &meta); err != nil {
		return nil, fmt.Errorf("reading %s: %w", dir, err)
	}
	log, err := openEventLog(filepath.Join(dir, "events.jsonl"))
	if err != nil {
		return nil, err
	}

	c := newConversationState(d, dir, log, meta)
	if err := c.replay(); err != nil {
		log.close()
		return nil, fmt.Errorf("replaying %s: %w", dir, err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if meta.OpenTurn != 0 {
		c.turn = &turn{number: meta.OpenTurn, message: meta.OpenMessage}
		c.emitLocked(EventError, map[string]any{"text": "The turn was cut short: lewdev-sandbox stopped, as when the sandbox stops."})
		c.finishTurnLocked(map[string]any{"stop_reason": "interrupted"})
	}

	return c, nil
}

// prompt starts a turn. It answers as soon as the turn has started, and
// starts the adapter, sets the conversation's settings and sends the prompt
// in the background, so a slow start, such as installing the adapter, never
// holds up the host. What goes wrong then ends the turn as failed, with an
// error event saying why. While a prompted turn runs, the prompt is steered
// into it, queued, or refused, as the request asks.
func (c *conversation) prompt(request Request) (promptResult, error) {
	blocks, err := promptBlocks(request.Prompt)
	if err != nil {
		return promptResult{}, &Error{Code: CodeInvalidRequest, Message: err.Error()}
	}
	schema, err := outputSchema(request.OutputSchema)
	if err != nil {
		return promptResult{}, &Error{Code: CodeInvalidRequest, Message: err.Error()}
	}
	item := queuedPrompt{Message: request.Message, Prompt: blocks, Model: request.Model, Mode: request.Mode, Effort: request.Effort, Fast: request.Fast, OnUnanswered: request.OnUnanswered, OutputSchema: schema}

	c.mu.Lock()
	if err := c.checkSettingsLocked(request); err != nil {
		c.mu.Unlock()
		return promptResult{}, err
	}
	if request.ReplyTimeoutSeconds > 0 {
		c.meta.ReplyTimeoutSeconds = request.ReplyTimeoutSeconds
	}
	// The host's copy of the instructions wins over the one kept in the
	// sandbox, which anything there could have changed. They apply when the
	// adapter next opens the session.
	if request.Instructions != "" && request.Instructions != c.meta.Instructions {
		c.meta.Instructions = request.Instructions
		c.saveLocked()
	}
	c.closing = false

	// A prompt sent again, as when a request is retried, is where it was.
	if c.turn != nil && c.turn.message == item.Message {
		c.mu.Unlock()
		return promptResult{turn: c.turn.number}, nil
	}
	if slices.ContainsFunc(c.meta.Queue, func(queued queuedPrompt) bool { return queued.Message == item.Message }) {
		c.mu.Unlock()
		return promptResult{queued: true}, nil
	}

	if !c.busyLocked() {
		t := c.startLocked(item)
		c.mu.Unlock()
		return promptResult{turn: t.number}, nil
	}

	if request.Steer {
		refusal := c.steerableLocked(item)
		if refusal == nil {
			c.mu.Unlock()
			result, err := c.steer(item)
			if err == nil || !request.Queue {
				return result, err
			}
			c.mu.Lock()
		} else if !request.Queue {
			c.mu.Unlock()
			return promptResult{}, refusal
		}
	}
	defer c.mu.Unlock()

	if !request.Queue {
		return promptResult{}, &Error{Code: CodeTurnRunning, Message: "A turn is already running in this conversation. Wait for it to finish, queue the prompt, or cancel the turn."}
	}

	c.meta.Queue = append(c.meta.Queue, item)
	c.saveLocked()
	c.drainLocked()
	if c.turn != nil && c.turn.message == item.Message {
		return promptResult{turn: c.turn.number}, nil
	}

	return promptResult{queued: true}, nil
}

// busyLocked says whether a prompt has to wait: a prompted turn runs or is
// starting, a prompt is being steered into it, or others wait before it. A
// turn the agent started itself gives way to a prompt.
func (c *conversation) busyLocked() bool {
	return c.starting || c.steering > 0 || len(c.meta.Queue) > 0 || (c.turn != nil && c.turn.origin == originPrompt)
}

// startLocked starts a prompt's turn with the settings it came with, ending
// a turn the agent started itself, which gives way to it.
func (c *conversation) startLocked(item queuedPrompt) *turn {
	if err := c.configureLocked(item.settings()); err != nil {
		c.daemon.logger.Warn("applying a prompt's settings", "conversation", c.meta.ID, "message", item.Message, "error", err)
	}

	c.starting = true
	if c.turn != nil {
		c.finishTurnLocked(map[string]any{"stop_reason": nil})
	}

	fields := map[string]any{"prompt": item.Prompt, "mode": c.meta.Mode, "model": nil}
	if c.meta.Model != "" {
		fields["model"] = c.meta.Model
	}
	if len(item.OutputSchema) > 0 {
		fields["output_schema"] = item.OutputSchema
	}
	t := c.openTurnLocked(originPrompt, item.Message, fields)
	t.outputSchema = item.OutputSchema
	c.runs++
	t.run = c.runs
	go c.run(t, c.adapter, item.Prompt)

	return t
}

// drainLocked starts the oldest queued prompt once nothing else runs.
func (c *conversation) drainLocked() {
	if c.closing || c.turn != nil || c.starting || c.steering > 0 || len(c.meta.Queue) == 0 {
		return
	}

	item := c.meta.Queue[0]
	c.meta.Queue = c.meta.Queue[1:]
	c.startLocked(item)
}

// removeQueuedLocked takes a prompt out of the queue, saying whether it was
// there.
func (c *conversation) removeQueuedLocked(message string) bool {
	for i, item := range c.meta.Queue {
		if item.Message == message {
			c.meta.Queue = append(c.meta.Queue[:i:i], c.meta.Queue[i+1:]...)
			c.saveLocked()
			return true
		}
	}

	return false
}

// steerQueued steers a queued prompt into the running turn. With no turn
// running, the prompt is next anyway, so it starts.
func (c *conversation) steerQueued(message string) (promptResult, error) {
	c.mu.Lock()
	index := slices.IndexFunc(c.meta.Queue, func(item queuedPrompt) bool { return item.Message == message })
	if index < 0 {
		c.mu.Unlock()
		return promptResult{}, &Error{Code: CodeNotQueued, Message: fmt.Sprintf("There's no queued prompt %q in this conversation.", message)}
	}
	item := c.meta.Queue[index]
	c.mu.Unlock()

	return c.steer(item)
}

// steerableLocked says why a prompt can't be steered into the running turn
// now, or nil when it can: a prompt's turn is under way at the agent, and
// isn't waiting on an approval or a question, which the agent would take
// the prompt after anyway. A prompt with an output schema runs as a turn of
// its own, as the schema is set as a turn starts.
func (c *conversation) steerableLocked(item queuedPrompt) *Error {
	switch {
	case len(item.OutputSchema) > 0:
		return &Error{Code: CodeNotSteerable, Message: "A prompt with an output schema runs as a turn of its own: queue it."}
	case c.turn == nil || c.turn.run == 0:
		return &Error{Code: CodeNotSteerable, Message: "No prompted turn is running to steer into."}
	case c.starting:
		return &Error{Code: CodeNotSteerable, Message: "The turn is still starting. Try again in a moment."}
	case c.adapter == nil || !c.adapter.steerable:
		return &Error{Code: CodeNotSteerable, Message: c.meta.Agent + "'s adapter can't take a prompt into a running turn."}
	case len(c.pending) > 0:
		return &Error{Code: CodeNotSteerable, Message: "The turn is waiting on an approval or a question. Answer it first."}
	case c.steering > 0:
		return &Error{Code: CodeNotSteerable, Message: "Another prompt is being steered into the turn. Try again in a moment."}
	}

	return nil
}

// steer sends a prompt into the running turn. Once the agent has taken it,
// that turn ends as steered, and what the agent does after the prompt is the
// prompt's own turn, so the conversation reads in order. When the turn had
// already ended, the prompt is sent as a turn of its own. A queued prompt
// stays queued until the agent has taken it.
func (c *conversation) steer(item queuedPrompt) (promptResult, error) {
	c.mu.Lock()
	if refusal := c.steerableLocked(item); refusal != nil {
		c.mu.Unlock()
		return promptResult{}, refusal
	}
	a := c.adapter
	sessionID := a.sessionID
	c.steering++
	c.mu.Unlock()

	// The steer counts until the agent answers, or the wait for it ends,
	// whichever is first; then queued prompts may start.
	var released atomic.Bool
	releaseLocked := func() {
		if released.CompareAndSwap(false, true) {
			c.steering--
			c.drainLocked()
		}
	}

	type outcome struct {
		result promptResult
		err    error
	}
	answered := make(chan outcome, 1)
	// The answer is taken in the reading goroutine, before what the agent
	// says after it, so that lands in the steered prompt's turn. Claude
	// answers promptRequired, rather than starting a turn the daemon didn't
	// ask for, when its turn has just ended.
	err := a.rpc.callAsync(steerMethod, map[string]any{
		"sessionId": sessionID,
		"prompt":    item.Prompt,
		"_meta":     map[string]any{"steering": map[string]any{"idleBehavior": "promptRequired"}},
	}, func(raw json.RawMessage, err error) {
		c.mu.Lock()
		defer c.mu.Unlock()
		result, err := c.steerAnsweredLocked(a, item, raw, err)
		releaseLocked()
		answered <- outcome{result, err}
	})
	if err != nil {
		c.mu.Lock()
		releaseLocked()
		c.mu.Unlock()
		return promptResult{}, &Error{Code: CodeNotSteerable, Message: "The prompt couldn't be sent to the agent: " + err.Error()}
	}

	timer := time.NewTimer(adapterSteerTimeout)
	defer timer.Stop()
	select {
	case o := <-answered:
		return o.result, o.err
	case <-timer.C:
		c.mu.Lock()
		releaseLocked()
		c.mu.Unlock()
		return promptResult{}, &Error{Code: CodeNotSteerable, Message: "The agent didn't say in time whether it took the prompt into its turn."}
	}
}

// steerAnsweredLocked acts on the agent's answer to a steer: the prompt's
// turn carries on from the running one, or, with that turn already over,
// the prompt starts as a turn of its own.
func (c *conversation) steerAnsweredLocked(a *adapter, item queuedPrompt, raw json.RawMessage, err error) (promptResult, error) {
	var result struct {
		Outcome string `json:"outcome"`
	}
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}

	switch {
	case err != nil:
		return promptResult{}, &Error{Code: CodeNotSteerable, Message: "The agent couldn't take the prompt into its turn: " + err.Error()}

	case result.Outcome == "promptRequired":
		c.removeQueuedLocked(item.Message)
		if c.turn == nil && !c.starting {
			return promptResult{turn: c.startLocked(item).number}, nil
		}
		// The turn's end hasn't reached the daemon yet: the prompt is next.
		c.meta.Queue = append([]queuedPrompt{item}, c.meta.Queue...)
		c.saveLocked()
		return promptResult{queued: true}, nil

	case result.Outcome == "injected", result.Outcome == "startedNewTurn":
		c.removeQueuedLocked(item.Message)
		if err := c.configureLocked(item.settings()); err != nil {
			c.daemon.logger.Warn("applying a prompt's settings", "conversation", c.meta.ID, "message", item.Message, "error", err)
		}
		return promptResult{turn: c.steeredTurnLocked(a, item).number, steered: true}, nil

	default:
		return promptResult{}, &Error{Code: CodeNotSteerable, Message: fmt.Sprintf("The agent couldn't take the prompt into its turn (%s).", result.Outcome)}
	}
}

// steeredTurnLocked ends the running turn as steered and opens the steered
// prompt's turn, which carries on from it: its tool calls, its cost from
// here, and the adapter's answer to the prompt that ends it. With no turn to
// carry on, as when Codex took the prompt as a turn of its own, the new
// turn ends once the agent goes quiet.
func (c *conversation) steeredTurnLocked(a *adapter, item queuedPrompt) *turn {
	run := 0
	var earlier []string
	var schema json.RawMessage
	if old := c.turn; old != nil && c.adapter == a {
		run = old.run
		earlier = append(slices.Clone(old.earlier), old.message)
		schema = old.outputSchema
		if old.quiet != nil {
			old.quiet.Stop()
		}
		c.closeOpenCallsLocked()
		fields := map[string]any{"stop_reason": stopReasonSteered, "next_turn": c.meta.Turns + 1, "next_message": item.Message}
		if old.cost != nil {
			fields["usage"] = turnUsage(nil, old.cost)
		}
		c.emitLocked(EventFinished, fields)
		c.turn = nil
	}

	fields := map[string]any{"prompt": item.Prompt, "mode": c.meta.Mode, "model": nil, "steered": true}
	if c.meta.Model != "" {
		fields["model"] = c.meta.Model
	}
	if len(schema) > 0 {
		fields["output_schema"] = schema
	}
	t := c.openTurnLocked(originPrompt, item.Message, fields)
	t.run = run
	t.earlier = earlier
	t.outputSchema = schema
	if run == 0 {
		c.endWhenQuietLocked(t)
	}

	return t
}

// run starts the adapter if need be, applies the conversation's settings,
// and sends the turn's prompt.
func (c *conversation) run(t *turn, a *adapter, blocks []any) {
	fail := func(message string) {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.starting = false
		if c.turn == t {
			c.emitLocked(EventError, map[string]any{"text": message})
			c.finishTurnLocked(map[string]any{"stop_reason": "failed"})
		}
		c.drainLocked()
		c.scheduleIdleLocked()
	}

	if a == nil {
		var err error
		if a, err = c.startAdapter(t.outputSchema); err != nil {
			fail(err.Error())
			return
		}
	}
	if err := c.useOutputSchema(a, t.outputSchema); err != nil {
		fail(err.Error())
		return
	}
	if err := c.applySettings(a); err != nil {
		fail("The agent refused a setting: " + err.Error())
		return
	}

	c.mu.Lock()
	c.starting = false
	if c.turn != t {
		// Cancelled while the adapter was starting.
		c.drainLocked()
		c.scheduleIdleLocked()
		c.mu.Unlock()
		return
	}
	if c.adapter != a {
		c.mu.Unlock()
		fail("The agent's adapter exited as the turn was starting." + logHint(a.logPath))
		return
	}
	sessionID := a.sessionID
	c.mu.Unlock()

	err := a.rpc.callAsync("session/prompt", map[string]any{"sessionId": sessionID, "prompt": blocks}, func(raw json.RawMessage, err error) {
		var result struct {
			StopReason string         `json:"stopReason"`
			Usage      map[string]any `json:"usage"`
		}
		if err == nil {
			err = json.Unmarshal(raw, &result)
		}
		c.promptAnswered(t, result.StopReason, result.Usage, err)
	})
	if err != nil && !errors.Is(err, errConnectionClosed) {
		fail("The prompt couldn't be sent: " + err.Error())
	}
	// A closed connection means the adapter is gone; adapterExited ends the
	// turn.
}

// configure records settings for the conversation's next turn.
func (c *conversation) configure(request Request) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	return c.configureLocked(request)
}

func (c *conversation) configureLocked(request Request) error {
	if err := c.checkSettingsLocked(request); err != nil {
		return err
	}

	if request.Mode != "" {
		c.meta.Mode = request.Mode
	}
	if request.Model != "" {
		c.meta.Model = request.Model
	}
	if request.Effort != "" {
		c.meta.Effort = request.Effort
	}
	if request.Fast != nil {
		c.meta.Fast = request.Fast
	}
	if request.OnUnanswered != "" {
		c.meta.OnUnanswered = request.OnUnanswered
	}

	return c.saveLocked()
}

// checkSettingsLocked refuses settings the conversation's agent doesn't
// have.
func (c *conversation) checkSettingsLocked(request Request) error {
	spec, err := specFor(c.meta.Agent)
	if err != nil {
		return &Error{Code: CodeUnknownAgent, Message: err.Error()}
	}
	if request.Mode != "" {
		if err := spec.checkMode(c.meta.Agent, request.Mode); err != nil {
			return &Error{Code: CodeUnsupportedMode, Message: err.Error()}
		}
	}
	if request.Fast != nil && spec.fast == "" {
		return &Error{Code: CodeSettingRefused, Message: c.meta.Agent + " has no fast mode."}
	}

	return checkOnUnanswered(request.OnUnanswered)
}

func checkOnUnanswered(value string) error {
	if value == "" || value == "allow" || value == "deny" {
		return nil
	}

	return &Error{Code: CodeInvalidRequest, Message: "on_unanswered must be allow or deny."}
}

// startAdapter starts the conversation's adapter and opens its session: a
// new one, or the agent's own from before, answering in the output schema
// given, for an adapter that takes it as the session opens.
func (c *conversation) startAdapter(schema json.RawMessage) (*adapter, error) {
	c.mu.Lock()
	meta := c.meta
	closing := c.closing
	c.mu.Unlock()
	if closing {
		return nil, errors.New("lewdev-sandbox's daemon is stopping")
	}

	args, err := c.daemon.adapterCommand(meta.Agent)
	if err != nil {
		return nil, err
	}
	command := args[0]
	if err := os.MkdirAll(meta.Directory, 0o755); err != nil {
		return nil, fmt.Errorf("making the conversation's directory: %w", err)
	}

	a := &adapter{logPath: filepath.Join(c.dir, "adapter.log"), settings: map[string]string{}, exited: make(chan struct{})}
	stderr, err := os.OpenFile(a.logPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, err
	}
	defer stderr.Close()

	// The adapter's stdout is a pipe of our own, not exec's, so a process
	// it leaves holding the pipe can't keep Wait from seeing it exit.
	stdoutRead, stdoutWrite, err := os.Pipe()
	if err != nil {
		return nil, err
	}

	spec, err := specFor(meta.Agent)
	if err != nil {
		return nil, err
	}
	env := c.daemon.adapterEnviron(meta.Agent)
	if spec.instructions == instructionsCodexConfig && meta.Instructions != "" {
		if env, err = withCodexInstructions(env, meta.Instructions); err != nil {
			return nil, err
		}
	}
	if spec.output == outputTurnSchema {
		if self, err := c.daemon.executable(); err == nil {
			env, a.codexProxy = withCodexProxy(env, self, c.outputSchemaFile())
		}
	}

	cmd := exec.Command(command, args[1:]...)
	cmd.Dir = meta.Directory
	cmd.Env = env
	cmd.Stdout = stdoutWrite
	cmd.Stderr = stderr
	// Its own process group, so stopping it stops what it started.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		stdoutRead.Close()
		stdoutWrite.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		stdoutRead.Close()
		stdoutWrite.Close()
		return nil, fmt.Errorf("starting %s: %w", command, err)
	}
	stdoutWrite.Close()

	a.cmd = cmd
	a.stdin = stdin
	a.rpc = newRPCConn(stdoutRead, stdin, rpcHandlers{
		notification: func(method string, params json.RawMessage) { c.handleNotification(a, method, params) },
		request: func(id json.RawMessage, method string, params json.RawMessage) {
			c.handleRequest(a, id, method, params)
		},
	})

	c.mu.Lock()
	c.adapter = a
	closing = c.closing
	c.mu.Unlock()
	if closing {
		// The daemon stopped as the adapter started, and didn't see it.
		c.stopAdapter(a)
	}

	go func() {
		err := cmd.Wait()
		// Let the reader take what the adapter wrote last, unless something
		// it started holds the pipe open.
		select {
		case <-a.rpc.Done():
		case <-time.After(2 * time.Second):
			stdoutRead.Close()
		}
		c.adapterExited(a, err)
		close(a.exited)
	}()

	if err := c.openSession(a, meta, command, schema); err != nil {
		c.stopAdapter(a)
		return nil, err
	}

	return a, nil
}

func (c *conversation) openSession(a *adapter, meta conversationMeta, command string, schema json.RawMessage) error {
	ctx, cancel := context.WithTimeout(context.Background(), adapterStartTimeout)
	defer cancel()

	var initialized struct {
		ProtocolVersion   int `json:"protocolVersion"`
		AgentCapabilities struct {
			SessionCapabilities struct {
				SystemPrompt json.RawMessage `json:"systemPrompt"`
			} `json:"sessionCapabilities"`
		} `json:"agentCapabilities"`
		Meta struct {
			Steering struct {
				Supported bool `json:"supported"`
			} `json:"steering"`
		} `json:"_meta"`
	}
	err := a.rpc.call(ctx, "initialize", map[string]any{
		"protocolVersion": 1,
		// Agents use their own tools in the sandbox, so the client serves
		// no file reads or terminals; it does take questions.
		"clientCapabilities": map[string]any{
			"fs":          map[string]any{"readTextFile": false, "writeTextFile": false},
			"terminal":    false,
			"elicitation": map[string]any{"form": map[string]any{}},
		},
		"clientInfo": map[string]any{"name": "lewdev-sandbox", "version": Version},
	}, &initialized)
	if err != nil {
		return fmt.Errorf("starting %s: %w%s", command, err, logHint(a.logPath))
	}
	if initialized.ProtocolVersion != 1 {
		return fmt.Errorf("%s speaks ACP version %d; lewdev-sandbox speaks version 1", command, initialized.ProtocolVersion)
	}
	a.steerable = initialized.Meta.Steering.Supported

	ctx, cancel = context.WithTimeout(context.Background(), adapterSessionTimeout)
	defer cancel()

	var session struct {
		SessionID     string         `json:"sessionId"`
		ConfigOptions []configOption `json:"configOptions"`
	}
	spec, _ := specFor(meta.Agent)
	if spec.instructions == instructionsSystemPrompt && meta.Instructions != "" {
		if offered := initialized.AgentCapabilities.SessionCapabilities.SystemPrompt; len(offered) == 0 || string(offered) == "null" {
			return fmt.Errorf("%s can't take the conversation's instructions: it doesn't offer ACP's systemPrompt. Update it", command)
		}
	}
	params := sessionParams(meta, schema, c.mcpServers(meta))
	if meta.AgentSessionID == "" {
		err = a.rpc.call(ctx, "session/new", params, &session)
	} else {
		params["sessionId"] = meta.AgentSessionID
		err = a.rpc.call(ctx, "session/resume", params, &session)
		session.SessionID = meta.AgentSessionID
	}
	if err != nil {
		return fmt.Errorf("opening the agent's session: %w%s", err, logHint(a.logPath))
	}
	if session.SessionID == "" {
		return errors.New("the agent's adapter opened a session without an id")
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	a.sessionID = session.SessionID
	if spec.output == outputFormat {
		a.outputSchema = string(schema)
	}
	setOptions(a.settings, session.ConfigOptions)
	if c.meta.AgentSessionID != session.SessionID {
		c.meta.AgentSessionID = session.SessionID
		return c.saveLocked()
	}

	return nil
}

// sessionParams are what a session is opened with, new or resumed: the
// directory, the conversation's instructions, and the output schema its
// turns answer in, for an adapter that takes them there. Instructions are
// sent on a resume too: an adapter started again knows nothing of them, and
// Claude would drop them at its next compaction.
func sessionParams(meta conversationMeta, schema json.RawMessage, mcpServers []any) map[string]any {
	if mcpServers == nil {
		mcpServers = []any{}
	}
	params := map[string]any{"cwd": meta.Directory, "mcpServers": mcpServers}
	spec, _ := specFor(meta.Agent)
	if sessionMeta := spec.openMeta(schema); sessionMeta != nil {
		params["_meta"] = sessionMeta
	}
	if spec.instructions == instructionsSystemPrompt && meta.Instructions != "" {
		params["systemPrompt"] = map[string]any{"mode": "append", "content": []any{map[string]any{"type": "text", "text": meta.Instructions}}}
	}

	return params
}

// mcpServers are the MCP servers a session is opened with: lewdev's own,
// lewdev-sandbox mcp, which serves lewdev's agent tools, while the host has
// listed some, told which conversation and agent call them.
func (c *conversation) mcpServers(meta conversationMeta) []any {
	if c.daemon.config.ToolsFile == "" {
		return nil
	}
	if _, err := os.Stat(c.daemon.config.ToolsFile); err != nil {
		return nil
	}
	self, err := c.daemon.executable()
	if err != nil || self == "" {
		return nil
	}

	return []any{map[string]any{
		"name":    "lewdev",
		"command": self,
		"args":    []any{"mcp"},
		"env": []any{
			map[string]any{"name": "LEWDEV_CONVERSATION", "value": meta.ID},
			map[string]any{"name": "LEWDEV_AGENT", "value": meta.Agent},
		},
	}}
}

// useOutputSchema readies the adapter for a turn that answers in the schema,
// or in words without one. Claude's session is opened again with it when
// it was opened with another, or none, which starts Claude's process
// again, so what it ran in the background stops. For Codex, the schema is
// left for lewdev-sandbox's stand-in for codex to add to the turn, and taken
// away for a turn without one.
func (c *conversation) useOutputSchema(a *adapter, schema json.RawMessage) error {
	c.mu.Lock()
	spec, _ := specFor(c.meta.Agent)
	meta := c.meta
	current := a.outputSchema
	sessionID := a.sessionID
	proxied := a.codexProxy
	c.mu.Unlock()

	switch spec.output {
	case outputFormat:
		if current == string(schema) {
			return nil
		}
		ctx, cancel := context.WithTimeout(context.Background(), adapterSessionTimeout)
		defer cancel()
		var session struct {
			ConfigOptions []configOption `json:"configOptions"`
		}
		params := sessionParams(meta, schema, c.mcpServers(meta))
		params["sessionId"] = sessionID
		if err := a.rpc.call(ctx, "session/resume", params, &session); err != nil {
			return fmt.Errorf("opening the agent's session again for the turn's output schema: %w%s", err, logHint(a.logPath))
		}
		c.mu.Lock()
		a.outputSchema = string(schema)
		setOptions(a.settings, session.ConfigOptions)
		c.mu.Unlock()

	case outputTurnSchema:
		if len(schema) == 0 {
			if err := os.Remove(c.outputSchemaFile()); err != nil && !errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("removing the last turn's output schema: %w", err)
			}
			return nil
		}
		if !proxied {
			return errors.New("Codex can only answer in an output schema when its own binary is at CODEX_PATH or on the PATH, rather than its adapter's bundled one")
		}
		data, err := json.Marshal(codexOutputSchema{Thread: sessionID, Schema: schema})
		if err != nil {
			return err
		}
		if err := os.WriteFile(c.outputSchemaFile(), data, 0o600); err != nil {
			return fmt.Errorf("writing the turn's output schema: %w", err)
		}

	default:
		if len(schema) > 0 {
			return fmt.Errorf("%s can't answer in an output schema", meta.Agent)
		}
	}

	return nil
}

// outputSchemaFile is where a Codex turn's output schema is left for
// lewdev-sandbox's stand-in for codex.
func (c *conversation) outputSchemaFile() string {
	return filepath.Join(c.dir, "output-schema.json")
}

// outputSchema reads a prompt's output schema: a JSON Schema, which must be
// an object, as both agents need, compacted. Nothing, or null, is none.
func outputSchema(raw json.RawMessage) (json.RawMessage, error) {
	raw = json.RawMessage(strings.TrimSpace(string(raw)))
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	var schema map[string]any
	if json.Unmarshal(raw, &schema) != nil {
		return nil, errors.New("output_schema must be a JSON Schema, as an object")
	}
	if schema["type"] != "object" {
		return nil, errors.New(`output_schema's type must be "object": agents answer in a JSON object`)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, raw); err != nil {
		return nil, err
	}

	return compact.Bytes(), nil
}

// applySettings sets the adapter's config options the conversation's mode,
// model and effort call for, where they differ.
func (c *conversation) applySettings(a *adapter) error {
	c.mu.Lock()
	spec, _ := specFor(c.meta.Agent)
	want := spec.settings(c.meta.Mode, c.meta.Model, c.meta.Effort, c.meta.Fast)
	c.mu.Unlock()

	for _, id := range sortedKeys(want) {
		c.mu.Lock()
		current := a.settings[id]
		c.mu.Unlock()
		if current == want[id] {
			continue
		}

		ctx, cancel := context.WithTimeout(context.Background(), adapterSettingTimeout)
		var result struct {
			ConfigOptions []configOption `json:"configOptions"`
		}
		err := a.rpc.call(ctx, "session/set_config_option", map[string]any{"sessionId": a.sessionID, "configId": id, "value": want[id]}, &result)
		cancel()
		if err != nil {
			return fmt.Errorf("setting %s to %s: %w", id, want[id], err)
		}

		c.mu.Lock()
		a.settings[id] = want[id]
		setOptions(a.settings, result.ConfigOptions)
		c.mu.Unlock()
	}

	return nil
}

func setOptions(settings map[string]string, options []configOption) {
	for _, option := range options {
		if option.ID != "" && option.CurrentValue != nil {
			settings[option.ID] = fmt.Sprint(option.CurrentValue)
		}
	}
}

// promptAnswered ends a prompted turn with the adapter's answer: the turn
// the prompt started, or, once prompts were steered into it, the last
// steered prompt's turn, which carries on from it.
func (c *conversation) promptAnswered(t *turn, stopReason string, usage map[string]any, err error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.turn == nil || c.turn.run != t.run {
		return
	}
	if err != nil {
		if errors.Is(err, errConnectionClosed) {
			// adapterExited reports it.
			return
		}
		c.emitLocked(EventError, map[string]any{"text": "The prompt failed: " + err.Error()})
		c.finishTurnLocked(map[string]any{"stop_reason": "failed"})
		return
	}

	c.finishTurnLocked(map[string]any{"stop_reason": stopReason, "usage": turnUsage(usage, c.turn.cost)})
}

// cancel stops the turn in progress. Approvals and questions it was waiting
// on are answered as cancelled. A message, given, is the turn's, or one
// that a prompt was steered into, which the turn carries on from; or a
// queued prompt's, which is taken out of the queue instead. Prompts still
// queued start once the turn ends.
func (c *conversation) cancel(message string) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	if message != "" && c.removeQueuedLocked(message) {
		return nil
	}
	if c.turn == nil || (message != "" && c.turn.message != message && !slices.Contains(c.turn.earlier, message)) {
		return &Error{Code: CodeNoTurn, Message: "No turn is running in this conversation."}
	}
	if c.starting || c.adapter == nil {
		// The prompt hasn't reached the agent yet.
		c.finishTurnLocked(map[string]any{"stop_reason": "cancelled"})
		return nil
	}

	for _, p := range c.pendingLocked() {
		c.resolveLocked(p, cancelledAnswer(p), map[string]any{"by": "cancel"})
	}
	if err := c.adapter.rpc.notify("session/cancel", map[string]any{"sessionId": c.adapter.sessionID}); err != nil {
		return &Error{Code: CodeAdapterFailed, Message: err.Error()}
	}

	// A prompted turn ends when the adapter answers the prompt; one the
	// agent started has nothing to answer.
	if c.turn.origin == originAgent {
		c.finishTurnLocked(map[string]any{"stop_reason": "cancelled"})
	}

	return nil
}

// reply answers an approval or a question.
func (c *conversation) reply(request Request) error {
	c.mu.Lock()
	defer c.mu.Unlock()

	p, ok := c.pending[request.Request]
	if !ok {
		return &Error{Code: CodeUnknownRequest, Message: fmt.Sprintf("There's no approval or question %q waiting in this conversation.", request.Request)}
	}

	switch p.kind {
	case EventApprovalRequest:
		if request.Decline {
			option := pickOption(p.options, "reject_once", "reject_always")
			var answer any = map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}
			if option != nil {
				answer = selectedAnswer(option.ID)
			}
			c.resolveLocked(p, answer, map[string]any{"by": "client", "declined": true, "option": optionID(option)})
			return nil
		}
		option := findOption(p.options, request.Option)
		if option == nil {
			return &Error{Code: CodeInvalidRequest, Message: fmt.Sprintf("Answer the approval with one of its options (%s), or decline it.", optionList(p.options))}
		}
		c.resolveLocked(p, selectedAnswer(option.ID), map[string]any{"by": "client", "option": option.ID})
	case EventQuestion:
		switch {
		case request.Decline:
			c.resolveLocked(p, map[string]any{"action": "decline"}, map[string]any{"by": "client", "declined": true})
		case request.Answers != nil:
			c.resolveLocked(p, map[string]any{"action": "accept", "content": request.Answers}, map[string]any{"by": "client", "answers": request.Answers})
		default:
			return &Error{Code: CodeInvalidRequest, Message: "Answer the question with answers, or decline it."}
		}
	}

	return nil
}

// expire applies the conversation's default to an approval or question no
// one answered in time.
func (c *conversation) expire(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()

	p, ok := c.pending[id]
	if !ok {
		return
	}

	if p.kind == EventQuestion {
		c.resolveLocked(p, map[string]any{"action": "cancel"}, map[string]any{"by": "timeout"})
		return
	}

	var option *permissionOption
	if c.meta.OnUnanswered == "allow" {
		option = pickOption(p.options, "allow_once", "allow_always")
	} else {
		option = pickOption(p.options, "reject_once", "reject_always")
	}
	var answer any = map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}
	if option != nil {
		answer = selectedAnswer(option.ID)
	}
	c.resolveLocked(p, answer, map[string]any{"by": "timeout", "option": optionID(option)})
}

func (c *conversation) resolveLocked(p *pendingRequest, answer any, fields map[string]any) {
	p.timer.Stop()
	delete(c.pending, p.id)
	if err := p.adapter.rpc.respond(p.rpcID, answer); err != nil {
		c.daemon.logger.Warn("answering the adapter", "conversation", c.meta.ID, "request", p.id, "error", err)
	}

	fields["request"] = p.id
	c.emitLocked(EventAnswered, fields)
}

func (c *conversation) pendingLocked() []*pendingRequest {
	out := make([]*pendingRequest, 0, len(c.pending))
	for _, id := range sortedKeys(c.pending) {
		out = append(out, c.pending[id])
	}

	return out
}

func cancelledAnswer(p *pendingRequest) any {
	if p.kind == EventQuestion {
		return map[string]any{"action": "cancel"}
	}

	return map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}
}

func selectedAnswer(optionID string) any {
	return map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": optionID}}
}

// findOption finds an approval's option by its id, or else by its kind,
// such as allow_once.
func findOption(options []permissionOption, idOrKind string) *permissionOption {
	if idOrKind == "" {
		return nil
	}
	for i := range options {
		if options[i].ID == idOrKind {
			return &options[i]
		}
	}

	return pickOption(options, idOrKind)
}

func pickOption(options []permissionOption, kinds ...string) *permissionOption {
	for _, kind := range kinds {
		for i := range options {
			if options[i].Kind == kind {
				return &options[i]
			}
		}
	}

	return nil
}

func optionID(option *permissionOption) any {
	if option == nil {
		return nil
	}

	return option.ID
}

func optionList(options []permissionOption) string {
	ids := make([]string, len(options))
	for i, option := range options {
		ids[i] = option.ID
	}

	return strings.Join(ids, ", ")
}

// handleNotification takes what the adapter tells the client.
func (c *conversation) handleNotification(a *adapter, method string, params json.RawMessage) {
	if method == sdkMessageMethod {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.adapter == a {
			c.handleSDKMessageLocked(a, params)
		}
		return
	}

	// Extensions such as _auth/status_update aren't lewdev's to pass on:
	// Claude's says "Not logged in" while it runs on the profile's token.
	if strings.HasPrefix(method, "_") {
		return
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.adapter != a {
		return
	}

	if method != "session/update" {
		c.emitLocked(EventRaw, map[string]any{"method": method, "params": params})
		return
	}

	var notification struct {
		Update map[string]any `json:"update"`
	}
	if err := json.Unmarshal(params, &notification); err != nil || notification.Update == nil {
		return
	}
	c.handleUpdateLocked(a, notification.Update)
}

// handleUpdateLocked turns one session/update into events.
func (c *conversation) handleUpdateLocked(a *adapter, update map[string]any) {
	kind, _ := update["sessionUpdate"].(string)
	c.lastActivity = c.daemon.now()

	if c.turn == nil && opensTurn(kind) {
		c.openTurnLocked(originAgent, "", map[string]any{"model": a.settings["model"], "mode": c.meta.Mode})
	}
	if c.turn != nil && c.turn.quiet != nil {
		c.turn.quiet.Reset(c.daemon.config.AgentTurnQuiet)
	}

	switch kind {
	case "agent_message_chunk", "agent_thought_chunk":
		eventType := EventText
		if kind == "agent_thought_chunk" {
			eventType = EventReasoning
		}
		content, _ := update["content"].(map[string]any)
		if content["type"] != "text" {
			c.emitLocked(EventRaw, map[string]any{"update": update})
			return
		}
		fields := map[string]any{"text": content["text"]}
		if id, ok := update["messageId"]; ok {
			fields["message_id"] = id
		}
		if eventType == EventText && c.turn != nil && len(c.turn.outputSchema) > 0 {
			c.turn.addText(stringField(update, "messageId"), stringField(content, "text"))
		}
		c.emitLocked(eventType, fields)

	case "tool_call", "tool_call_update":
		// What the agent says after a tool call is a message of its own.
		if c.turn != nil {
			c.turn.lastMessage = toolCallMessage
		}
		call := c.mergeToolCallLocked(update)
		c.emitToolCallLocked(call)
		c.toolCallChangedLocked(call)
		// Codex streams a command's output in its own metadata, a piece
		// at a time, as the command writes it.
		meta, _ := update["_meta"].(map[string]any)
		if delta, ok := meta["terminal_output_delta"].(map[string]any); ok {
			if data, _ := delta["data"].(string); data != "" {
				c.emitLocked(EventToolOutput, map[string]any{"call_id": call["call_id"], "terminal_id": valueOr(stringField(delta, "terminal_id"), stringField(call, "call_id")), "text": data})
			}
		}

	case "plan":
		c.emitLocked(EventPlan, map[string]any{"entries": update["entries"]})

	case "usage_update":
		fields := map[string]any{"context_tokens": update["used"], "context_size": update["size"]}
		cost := c.turnCostLocked(a, update["cost"])
		if cost != nil {
			fields["cost"] = cost["amount"]
			fields["currency"] = cost["currency"]
		}
		meta, _ := update["_meta"].(map[string]any)
		if sender := peerSender(meta["_claude/origin"]); sender != "" && c.turn != nil && c.turn.origin == originAgent {
			c.turn.sender = sender
		}
		if limit, ok := meta["_claude/rateLimit"]; ok {
			fields["rate_limit"] = limit
		}
		c.emitLocked(EventUsage, fields)

		// Claude ends a turn it started itself with its cost, and nothing
		// else.
		if c.turn != nil && cost != nil {
			c.turn.cost = cost
			if c.turn.origin == originAgent {
				c.finishTurnLocked(map[string]any{"stop_reason": nil, "usage": turnUsage(nil, cost)})
			}
		}

	case "session_info_update":
		// Codex also reports its thread's status here, which the
		// conversation's own state already says.
		if title, ok := update["title"].(string); ok && title != "" {
			c.meta.Title = title
			c.saveLocked()
			c.emitLocked(EventTitle, map[string]any{"title": title})
		}

	case "current_mode_update":
		if mode, ok := update["currentModeId"].(string); ok {
			a.settings["mode"] = mode
			c.modeChangedLocked(a)
		}

	case "config_option_update":
		var options []configOption
		if data, err := json.Marshal(update["configOptions"]); err == nil && json.Unmarshal(data, &options) == nil {
			setOptions(a.settings, options)
			c.modeChangedLocked(a)
		}

	case "available_commands_update":
		spec, _ := specFor(c.meta.Agent)
		commands, _ := update["availableCommands"].([]any)
		visible := spec.visibleCommands(commands)
		// Claude sends its long list twice as each session starts; pass it
		// on only when it changes.
		if key := string(mustMarshal(visible)); key != c.commands {
			c.commands = key
			c.emitLocked(EventCommands, map[string]any{"commands": visible})
		}

	case "user_message_chunk":
		// Only sent when replaying a session, which the daemon doesn't do.

	default:
		c.emitLocked(EventRaw, map[string]any{"update": update})
	}
}

// modeChangedLocked reports the mode when the adapter's settings now amount
// to another, as when an approved plan picks the next mode.
func (c *conversation) modeChangedLocked(a *adapter) {
	spec, _ := specFor(c.meta.Agent)
	mode := spec.modeFrom(a.settings)
	if mode == "" || mode == c.meta.Mode {
		return
	}
	c.meta.Mode = mode
	c.saveLocked()
	c.emitLocked(EventMode, map[string]any{"mode": mode})
}

// opensTurn says whether an update is the agent working, which, outside a
// turn, means the agent started one itself.
func opensTurn(kind string) bool {
	switch kind {
	case "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan":
		return true
	}

	return false
}

// mergeToolCallLocked folds an update into its tool call's state, which
// each tool_call event carries whole. An update only carries what changed.
func (c *conversation) mergeToolCallLocked(update map[string]any) map[string]any {
	id, _ := update["toolCallId"].(string)
	call := c.calls[id]
	if call == nil {
		call = map[string]any{"call_id": id}
		c.calls[id] = call
	}

	for _, field := range []string{"title", "kind", "status"} {
		if value, ok := update[field].(string); ok && value != "" {
			call[field] = value
		}
	}
	if input, ok := update["rawInput"]; ok {
		call["input"] = input
		// Work the agent left running in the background, which it will
		// report on in a turn of its own.
		if fields, ok := input.(map[string]any); ok && fields["run_in_background"] == true {
			c.background[id] = true
		}
	}
	if output, ok := update["rawOutput"]; ok {
		call["output"] = output
	}
	if content, ok := update["content"]; ok {
		call["content"] = keepTerminals(call["content"], toolContent(content))
	}
	if locations, ok := update["locations"]; ok {
		call["locations"] = locations
	}

	// Codex describes a command's terminal in its own metadata: where it
	// runs, and how it exited. Its output comes as tool_output events.
	meta, _ := update["_meta"].(map[string]any)
	for _, key := range []string{"terminal_info", "terminal_output_delta", "terminal_exit"} {
		terminal, ok := meta[key].(map[string]any)
		if !ok {
			continue
		}
		item := terminalItem(call, valueOr(stringField(terminal, "terminal_id"), id))
		if key == "terminal_info" && terminal["cwd"] != nil {
			item["directory"] = terminal["cwd"]
		}
		if key == "terminal_exit" {
			item["exit_code"] = terminal["exit_code"]
			item["signal"] = terminal["signal"]
		}
	}

	return call
}

// terminalItem is the call's terminal content with the id, added if the
// call has none, as Codex's commands it recognises, such as listing files,
// don't say they have one.
func terminalItem(call map[string]any, terminalID string) map[string]any {
	content, _ := call["content"].([]any)
	for _, entry := range content {
		if item, ok := entry.(map[string]any); ok && item["type"] == "terminal" && item["terminal_id"] == terminalID {
			return item
		}
	}
	item := map[string]any{"type": "terminal", "terminal_id": terminalID}
	call["content"] = append(content, item)

	return item
}

// keepTerminals carries what was known of each terminal, such as how it
// exited, into content that names it again.
func keepTerminals(old any, content []any) []any {
	previous, _ := old.([]any)
	for _, entry := range content {
		item, ok := entry.(map[string]any)
		if !ok || item["type"] != "terminal" {
			continue
		}
		for _, oldEntry := range previous {
			oldItem, ok := oldEntry.(map[string]any)
			if !ok || oldItem["type"] != "terminal" || oldItem["terminal_id"] != item["terminal_id"] {
				continue
			}
			for key, value := range oldItem {
				if _, set := item[key]; !set {
					item[key] = value
				}
			}
		}
	}

	return content
}

func stringField(fields map[string]any, key string) string {
	value, _ := fields[key].(string)

	return value
}

// peerSender is who sent the message from another session that Claude
// answered, by the name the session goes by, else its address, from the
// origin Claude reports a cycle's usage with. It's empty for any other
// origin.
func peerSender(raw any) string {
	origin, _ := raw.(map[string]any)
	if origin["kind"] != originPeer {
		return ""
	}

	return valueOr(stringField(origin, "name"), stringField(origin, "from"))
}

// closeOpenCallsLocked reports each of the turn's tool calls the agent
// hasn't said has ended as unreported, as the turn ends: Codex doesn't report
// again on a command it leaves running, which would otherwise look like it
// runs forever. A call that carries on into a steered prompt's turn is
// reported there afresh when it changes.
func (c *conversation) closeOpenCallsLocked() {
	for _, call := range c.openCalls.open(c.turn.number) {
		call["status"] = toolCallUnreported
		id, _ := call["call_id"].(string)
		delete(c.callsSent, id)
		c.emitLocked(EventToolCall, call)
	}
}

// emitToolCallLocked reports a tool call's state, unless it's the same as
// last reported: adapters send updates that change nothing.
func (c *conversation) emitToolCallLocked(call map[string]any) {
	id, _ := call["call_id"].(string)
	state := string(mustMarshal(call))
	if c.callsSent[id] == state {
		return
	}
	c.callsSent[id] = state
	c.emitLocked(EventToolCall, call)
}

// toolContent renames a tool call's content into lewdev's words.
func toolContent(raw any) []any {
	items, _ := raw.([]any)
	out := make([]any, 0, len(items))
	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}
		switch entry["type"] {
		case "content":
			inner, _ := entry["content"].(map[string]any)
			if inner["type"] == "text" {
				out = append(out, map[string]any{"type": "text", "text": inner["text"]})
			} else {
				out = append(out, map[string]any{"type": inner["type"], "content": inner})
			}
		case "diff":
			out = append(out, map[string]any{"type": "diff", "path": entry["path"], "old_text": entry["oldText"], "new_text": entry["newText"]})
		case "terminal":
			out = append(out, map[string]any{"type": "terminal", "terminal_id": entry["terminalId"]})
		default:
			out = append(out, entry)
		}
	}

	return out
}

// turnCostLocked takes the adapter's cost, a running total for its
// session, and gives what the open turn has cost so far: what the total has
// grown by since the turn's last report, added up. A new adapter starts
// its total again from nothing. Without a turn, or a cost, it's nil.
func (c *conversation) turnCostLocked(a *adapter, raw any) map[string]any {
	reported, _ := raw.(map[string]any)
	amount, ok := reported["amount"].(float64)
	if !ok {
		return nil
	}
	spent := amount - a.costTotal
	if spent < 0 {
		spent = amount
	}
	a.costTotal = amount
	if c.turn == nil {
		return nil
	}

	sofar := spent
	if previous, ok := c.turn.cost["amount"].(float64); ok {
		sofar += previous
	}
	// Without the float error the subtraction leaves, far below a cent.
	sofar = math.Round(sofar*1e10) / 1e10

	return map[string]any{"amount": sofar, "currency": reported["currency"]}
}

// turnUsage renames a prompt's usage into lewdev's words, with the cost the
// turn reported.
func turnUsage(usage map[string]any, cost map[string]any) map[string]any {
	names := map[string]string{
		"inputTokens":       "input_tokens",
		"outputTokens":      "output_tokens",
		"cachedReadTokens":  "cached_read_tokens",
		"cachedWriteTokens": "cached_write_tokens",
		"thoughtTokens":     "reasoning_tokens",
		"totalTokens":       "total_tokens",
	}
	out := map[string]any{}
	for from, to := range names {
		if value, ok := usage[from]; ok {
			out[to] = value
		}
	}
	if cost != nil {
		out["cost"] = cost["amount"]
		out["currency"] = cost["currency"]
	}

	return out
}

// handleRequest takes what the adapter asks the client: an approval or a
// question, which waits for the host's answer.
func (c *conversation) handleRequest(a *adapter, id json.RawMessage, method string, params json.RawMessage) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.adapter != a {
		a.rpc.respondError(id, -32603, "The conversation has moved on.")
		return
	}

	switch method {
	case "session/request_permission":
		var request struct {
			ToolCall map[string]any     `json:"toolCall"`
			Options  []permissionOption `json:"options"`
		}
		if err := json.Unmarshal(params, &request); err != nil {
			a.rpc.respondError(id, -32602, "Invalid params")
			return
		}
		c.ensureTurnLocked(a)
		fields := map[string]any{"options": approvalOptions(request.Options)}
		if request.ToolCall != nil {
			call := c.mergeToolCallLocked(request.ToolCall)
			c.emitToolCallLocked(call)
			fields["call_id"] = call["call_id"]
			fields["title"] = call["title"]
			fields["kind"] = call["kind"]
		}
		c.waitForAnswerLocked(a, id, EventApprovalRequest, request.Options, fields)

	case "elicitation/create":
		var request struct {
			Mode            string `json:"mode"`
			Message         string `json:"message"`
			RequestedSchema any    `json:"requestedSchema"`
			ToolCallID      string `json:"toolCallId"`
			URL             string `json:"url"`
		}
		if err := json.Unmarshal(params, &request); err != nil {
			a.rpc.respondError(id, -32602, "Invalid params")
			return
		}
		c.ensureTurnLocked(a)
		if request.Mode != "form" {
			a.rpc.respond(id, map[string]any{"action": "decline"})
			c.emitLocked(EventError, map[string]any{"text": "The agent asked for something lewdev can't show (" + request.Mode + "), and was told no.", "url": request.URL})
			return
		}
		fields := map[string]any{"text": request.Message, "schema": request.RequestedSchema}
		if request.ToolCallID != "" {
			fields["call_id"] = request.ToolCallID
		}
		c.waitForAnswerLocked(a, id, EventQuestion, nil, fields)

	default:
		// File reads and terminals: the client offered neither.
		a.rpc.respondError(id, -32601, "Method not found")
	}
}

func (c *conversation) ensureTurnLocked(a *adapter) {
	if c.turn == nil {
		c.openTurnLocked(originAgent, "", map[string]any{"model": a.settings["model"], "mode": c.meta.Mode})
	}
	c.lastActivity = c.daemon.now()
}

func (c *conversation) waitForAnswerLocked(a *adapter, rpcID json.RawMessage, kind string, options []permissionOption, fields map[string]any) {
	timeout := c.daemon.config.ReplyTimeout
	if c.meta.ReplyTimeoutSeconds > 0 {
		timeout = time.Duration(c.meta.ReplyTimeoutSeconds) * time.Second
	}

	p := &pendingRequest{id: newID("req"), rpcID: rpcID, adapter: a, kind: kind, options: options}
	p.timer = time.AfterFunc(timeout, func() { c.expire(p.id) })
	c.pending[p.id] = p

	fields["request"] = p.id
	fields["expires_at"] = c.daemon.now().Add(timeout).UTC().Truncate(time.Second)
	c.emitLocked(kind, fields)
}

func approvalOptions(options []permissionOption) []any {
	out := make([]any, len(options))
	for i, option := range options {
		out[i] = map[string]any{"id": option.ID, "name": option.Name, "kind": option.Kind}
	}

	return out
}

func (c *conversation) openTurnLocked(origin, message string, fields map[string]any) *turn {
	if c.idle != nil {
		c.idle.Stop()
	}

	c.meta.Turns++
	t := &turn{number: c.meta.Turns, message: message, origin: origin}
	c.turn = t
	c.meta.OpenTurn = t.number
	c.meta.OpenMessage = message
	c.saveLocked()

	if origin == originAgent {
		c.endWhenQuietLocked(t)
	}

	fields["origin"] = origin
	fields["conversation"] = c.meta.ID
	fields["agent"] = c.meta.Agent
	c.emitLocked(EventStarted, fields)

	return t
}

// endWhenQuietLocked ends a turn no prompt to the adapter will end, once
// the agent has gone quiet.
func (c *conversation) endWhenQuietLocked(t *turn) {
	t.quiet = time.AfterFunc(c.daemon.config.AgentTurnQuiet, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.turn == t {
			c.finishTurnLocked(map[string]any{"stop_reason": nil})
		}
	})
}

func (c *conversation) finishTurnLocked(fields map[string]any) {
	t := c.turn
	if t == nil {
		return
	}
	if t.quiet != nil {
		t.quiet.Stop()
	}

	// An approval still open can't be answered once its turn is over.
	for _, p := range c.pendingLocked() {
		c.resolveLocked(p, cancelledAnswer(p), map[string]any{"by": "turn_end"})
	}
	c.closeOpenCallsLocked()

	if t.sender != "" {
		fields["origin"] = originPeer
		fields["sender"] = t.sender
	}
	if len(t.outputSchema) > 0 {
		c.outputLocked(t, fields)
	}
	c.emitLocked(EventFinished, fields)
	c.turn = nil
	c.calls = map[string]map[string]any{}
	c.callsSent = map[string]string{}
	c.meta.OpenTurn = 0
	c.meta.OpenMessage = ""
	c.saveLocked()

	// A turn the agent started itself reports on work it left in the
	// background, unless it answered another session.
	if t.origin == originAgent && t.sender == "" {
		for _, id := range sortedKeys(c.background) {
			delete(c.background, id)
			break
		}
	}

	c.drainLocked()
	c.scheduleIdleLocked()
}

// toolCallMessage stands for a tool call between the agent's messages, so
// the text after it is a message of its own, even from an adapter that
// gives its messages no ids.
const toolCallMessage = "\x00tool_call"

// addText adds text the agent said to the message it's in, starting the
// message afresh when it's another.
func (t *turn) addText(messageID, text string) {
	if messageID != t.lastMessage {
		t.lastMessage = messageID
		t.lastText.Reset()
	}
	t.lastText.WriteString(text)
}

// outputLocked puts a turn's output on its finished event, as it ends: the
// JSON the agent answered in, or null when it gave none, which an error
// event explains, unless the turn was stopped or failed. Claude's comes
// with its result; Codex's is its last message, which its schema made
// JSON. A Codex turn's schema is then taken away.
func (c *conversation) outputLocked(t *turn, fields map[string]any) {
	spec, _ := specFor(c.meta.Agent)
	if spec.output == outputTurnSchema {
		os.Remove(c.outputSchemaFile())
		if t.output == nil && t.outputFailed == "" {
			text := strings.TrimSpace(t.lastText.String())
			if json.Valid([]byte(text)) && strings.HasPrefix(text, "{") {
				t.output = json.RawMessage(text)
			} else {
				t.outputFailed = "The agent's last message isn't JSON in the output schema"
				if text != "" {
					t.outputFailed += ": " + truncateText(text, 500)
				}
			}
		}
	}

	fields["output"] = nil
	if t.output != nil {
		fields["output"] = t.output
		return
	}
	switch fields["stop_reason"] {
	case "cancelled", "failed", "interrupted":
		return
	}
	problem := t.outputFailed
	if problem == "" {
		problem = "The agent ended its turn without answering in the output schema."
	}
	c.emitLocked(EventError, map[string]any{"text": problem})
}

// truncateText cuts text to at most max bytes, at a rune's start, marking
// the cut.
func truncateText(text string, max int) string {
	if len(text) <= max {
		return text
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}

	return text[:cut] + "…"
}

// scheduleIdleLocked stops the adapter once the conversation has been idle
// long enough: longer while the agent has work in the background.
func (c *conversation) scheduleIdleLocked() {
	if c.idle != nil {
		c.idle.Stop()
	}
	a := c.adapter
	if a == nil || c.starting || c.turn != nil || len(c.pending) > 0 {
		return
	}

	wait := c.daemon.config.AdapterIdle
	if c.hasBackgroundWorkLocked() {
		wait = c.daemon.config.BackgroundIdle
	}
	c.idle = time.AfterFunc(wait, func() {
		c.mu.Lock()
		idle := c.adapter == a && !c.starting && c.turn == nil && len(c.pending) == 0
		if idle && c.daemon.now().Sub(c.lastActivity) < wait {
			c.scheduleIdleLocked()
			idle = false
		}
		c.mu.Unlock()
		if idle {
			c.stopAdapter(a)
		}
	})
}

// stopAdapter stops an adapter and everything it started.
func (c *conversation) stopAdapter(a *adapter) {
	if !a.stopping.CompareAndSwap(false, true) {
		return
	}
	a.stdin.Close()
	syscall.Kill(-a.cmd.Process.Pid, syscall.SIGTERM)

	go func() {
		select {
		case <-a.exited:
		case <-time.After(adapterStopGrace):
			syscall.Kill(-a.cmd.Process.Pid, syscall.SIGKILL)
		}
	}()
}

// adapterExited cleans up after an adapter, and reports it when nothing
// asked it to stop.
func (c *conversation) adapterExited(a *adapter, err error) {
	// Whatever it left running in its group goes with it.
	syscall.Kill(-a.cmd.Process.Pid, syscall.SIGKILL)

	c.mu.Lock()
	defer c.mu.Unlock()

	if c.adapter != a {
		return
	}
	c.adapter = nil
	c.background = map[string]bool{}
	// What it ran in the background went with it.
	for _, id := range sortedKeys(c.tasks) {
		c.endTaskLocked(c.tasks[id], TaskStopped, "")
	}
	c.tasks = map[string]*Task{}
	c.endedTasks = map[string]bool{}
	for _, p := range c.pendingLocked() {
		p.timer.Stop()
		delete(c.pending, p.id)
	}

	if a.stopping.Load() {
		if c.turn != nil {
			c.finishTurnLocked(map[string]any{"stop_reason": "interrupted"})
		}
		return
	}

	message := "The agent's adapter exited"
	if err != nil {
		message += ": " + err.Error()
	}
	c.emitLocked(EventError, map[string]any{"text": message + "." + logHint(a.logPath)})
	if c.turn != nil {
		c.finishTurnLocked(map[string]any{"stop_reason": "failed"})
	}
}

// shutdown stops the conversation's adapter as the daemon stops.
func (c *conversation) shutdown() <-chan struct{} {
	c.mu.Lock()
	c.closing = true
	a := c.adapter
	if c.idle != nil {
		c.idle.Stop()
	}
	c.mu.Unlock()

	if a == nil {
		done := make(chan struct{})
		close(done)
		return done
	}
	c.stopAdapter(a)

	return a.exited
}

// activeLocked says whether the conversation isn't idle: in a turn, waiting
// on an answer, with prompts to steer or queued, or with work in the
// background.
func (c *conversation) activeLocked() bool {
	return c.turn != nil || c.starting || len(c.pending) > 0 || c.steering > 0 || len(c.meta.Queue) > 0 || c.hasBackgroundWorkLocked()
}

// emitLocked appends an event to the conversation's log, in its turn.
func (c *conversation) emitLocked(eventType string, fields map[string]any) {
	event := Event{Type: eventType, At: c.daemon.now(), Turn: c.meta.Turns, Fields: fields}
	if c.turn != nil {
		event.Turn = c.turn.number
		event.Message = c.turn.message
	}
	appended, err := c.log.append(event)
	if err != nil {
		c.daemon.logger.Error("writing an event", "conversation", c.meta.ID, "type", eventType, "error", err)
		return
	}
	c.openCalls.feed(appended)
}

// saveLocked writes the conversation's settings, replacing the file whole
// so a crash never leaves half of it.
func (c *conversation) saveLocked() error {
	data, err := json.MarshalIndent(c.meta, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(c.dir, "conversation.json")
	if err := os.WriteFile(path+".tmp", data, 0o600); err != nil {
		c.daemon.logger.Error("saving a conversation", "conversation", c.meta.ID, "error", err)
		return err
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		c.daemon.logger.Error("saving a conversation", "conversation", c.meta.ID, "error", err)
		return err
	}

	return nil
}

// status reports the conversation's state.
func (c *conversation) status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()

	status := Status{
		ID:             c.meta.ID,
		Agent:          c.meta.Agent,
		AgentSessionID: c.meta.AgentSessionID,
		Directory:      c.meta.Directory,
		Model:          c.meta.Model,
		Mode:           c.meta.Mode,
		Effort:         c.meta.Effort,
		OnUnanswered:   c.meta.OnUnanswered,
		Title:          c.meta.Title,
		State:          StateIdle,
		Turns:          c.meta.Turns,
		LastEvent:      c.log.last(),
		AdapterRunning: c.adapter != nil,
	}
	if c.meta.Worktree != nil {
		worktree := c.meta.Worktree.Worktree
		status.Worktree = &worktree
	}
	switch {
	case c.turn != nil && len(c.pending) > 0:
		status.State = StateWaiting
	case c.turn != nil || c.starting:
		status.State = StateRunning
	case c.hasBackgroundWorkLocked():
		status.State = StateBackground
	}
	status.Tasks = c.backgroundTasksLocked()
	if c.turn != nil {
		status.Turn = c.turn.number
		status.Message = c.turn.message
		status.Origin = c.turn.origin
	}
	for _, p := range c.pendingLocked() {
		status.Pending = append(status.Pending, p.id)
	}
	for _, item := range c.meta.Queue {
		status.Queued = append(status.Queued, item.Message)
	}

	return status
}

// promptBlocks reads a prompt: plain text, or ACP content blocks such as
// text, images and resource links.
func promptBlocks(raw json.RawMessage) ([]any, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return nil, errors.New("prompt is required")
	}

	var text string
	if err := json.Unmarshal(raw, &text); err == nil {
		if strings.TrimSpace(text) == "" {
			return nil, errors.New("prompt is required")
		}
		return []any{map[string]any{"type": "text", "text": text}}, nil
	}

	var blocks []any
	if err := json.Unmarshal(raw, &blocks); err != nil || len(blocks) == 0 {
		return nil, errors.New("prompt must be text, or a list of content blocks")
	}
	for _, block := range blocks {
		fields, ok := block.(map[string]any)
		if _, typed := fields["type"].(string); !ok || !typed {
			return nil, errors.New("each of the prompt's content blocks needs a type")
		}
	}

	return blocks, nil
}

// logHint returns the end of an adapter's stderr, to explain a failure.
func logHint(path string) string {
	data, err := os.ReadFile(path)
	if err != nil || len(strings.TrimSpace(string(data))) == 0 {
		return ""
	}
	const keep = 2000
	if len(data) > keep {
		data = data[len(data)-keep:]
	}

	return " Its output ended: " + strings.TrimSpace(string(data))
}

// newID returns an id with a prefix, as the app's are: the prefix, an
// underscore and 14 letters and digits.
func newID(prefix string) string {
	const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
	random := make([]byte, 14)
	rand.Read(random)
	for i, b := range random {
		random[i] = alphabet[int(b)%len(alphabet)]
	}

	return prefix + "_" + string(random)
}
