package agentd

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"sync"
	"syscall"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/prepare"
)

// Commands the daemon takes over its socket.
const (
	CommandPrompt    = "prompt"
	CommandSteer     = "steer"
	CommandCancel    = "cancel"
	CommandReply     = "reply"
	CommandConfigure = "configure"
	CommandStatus    = "status"
	CommandClose     = "close"
	CommandDelete    = "delete"
	CommandOptions   = "options"
	CommandStopTask  = "stop_task"

	// CommandRemoveWorktree removes a conversation's git worktree, before
	// the conversation is deleted.
	CommandRemoveWorktree = "remove_worktree"

	// CommandAttach turns the connection into a channel's: frames both
	// ways for as long as it's open. See attach.go.
	CommandAttach = "attach"

	// CommandToolCall asks the host, through the channel attached last, to
	// run one of lewdev's agent tools.
	CommandToolCall = "tool_call"

	// CommandPrepare makes sure an agent can run; see package prepare.
	CommandPrepare = "prepare"
)

// Request is one command to the daemon, one JSON object per connection.
type Request struct {
	Command      string `json:"command"`
	Conversation string `json:"conversation,omitempty"`

	// For prompt: the turn's message id, which the host reserved, and
	// the prompt, as text or ACP content blocks. A conversation's first
	// prompt also names its agent and directory, and may name the agent's
	// own session to carry on with. Each prompt may carry the
	// conversation's instructions for the end of the agent's system prompt,
	// which the conversation keeps, the latest over what it had. For steer,
	// the queued prompt's message; for cancel, the turn's or the queued
	// prompt's, when given.
	Message        string          `json:"message,omitempty"`
	Prompt         json.RawMessage `json:"prompt,omitempty"`
	Agent          string          `json:"agent,omitempty"`
	Directory      string          `json:"directory,omitempty"`
	AgentSessionID string          `json:"agent_session_id,omitempty"`
	Instructions   string          `json:"instructions,omitempty"`

	// For prompt: the JSON Schema, an object, that this turn's answer is to
	// match, which its finished event then carries as output. A prompt with
	// one runs as a turn of its own, so it can't be steered.
	OutputSchema json.RawMessage `json:"output_schema,omitempty"`

	// For a conversation's first prompt: a git worktree of its own, of the
	// repository its directory is in, which the agent then works in.
	Worktree *WorktreeRequest `json:"worktree,omitempty"`

	// For stop_task: the task's id.
	Task string `json:"task,omitempty"`

	// For remove_worktree: the worktree's path, and whether to remove it
	// with changes no one committed.
	Path  string `json:"path,omitempty"`
	Force bool   `json:"force,omitempty"`

	// For prompt, while a turn runs: Steer sends the prompt into it, and
	// Queue holds it until the turns before it have ended. Without either
	// it's refused with turn_running. A steer the agent can't take is
	// queued when Queue is set too.
	Queue bool `json:"queue,omitempty"`
	Steer bool `json:"steer,omitempty"`

	// For prompt and configure: settings from this turn on.
	Model        string `json:"model,omitempty"`
	Mode         string `json:"mode,omitempty"`
	Effort       string `json:"effort,omitempty"`
	Fast         *bool  `json:"fast,omitempty"`
	OnUnanswered string `json:"on_unanswered,omitempty"`

	// For prompt: how long an approval or question waits for an answer,
	// in seconds.
	ReplyTimeoutSeconds int `json:"reply_timeout_seconds,omitempty"`

	// Version is the build of lewdev-sandbox the caller expects. An idle
	// daemon of another build answers upgrade and stops, so the caller's
	// starts in its place.
	Version string `json:"version,omitempty"`

	// For reply: the approval's or question's id, and the answer: an
	// approval's option (its id or kind), a question's answers, or decline.
	Request string         `json:"request,omitempty"`
	Option  string         `json:"option,omitempty"`
	Answers map[string]any `json:"answers,omitempty"`
	Decline bool           `json:"decline,omitempty"`

	// For options: how long to wait, in seconds, for an agent's options to
	// be read before answering that they're loading. Agent, when given,
	// names the one agent to read.
	WaitSeconds int `json:"wait_seconds,omitempty"`

	// For tool_call: the tool, its input, and who calls it, which the host
	// is given as they are.
	Tool   string          `json:"tool,omitempty"`
	Input  json.RawMessage `json:"input,omitempty"`
	Caller json.RawMessage `json:"caller,omitempty"`

	// For prepare: what the agent needs.
	Spec *prepare.Spec `json:"spec,omitempty"`
}

// Response is the daemon's answer to a Request.
type Response struct {
	OK    bool   `json:"ok"`
	Error *Error `json:"error,omitempty"`
	Turn  int    `json:"turn,omitempty"`

	// For prompt and steer: the prompt was queued, or steered into the
	// running turn, whose part after it is Turn.
	Queued  bool `json:"queued,omitempty"`
	Steered bool `json:"steered,omitempty"`

	Conversation  *Status  `json:"conversation,omitempty"`
	Conversations []Status `json:"conversations,omitempty"`

	// Worktree is, for prompt, the conversation's own worktree, when it has
	// one.
	Worktree *Worktree `json:"worktree,omitempty"`

	// Options are each agent's, for options.
	Options []OptionsState `json:"options,omitempty"`

	// Result is the tool's result, for tool_call.
	Result json.RawMessage `json:"result,omitempty"`

	// Prepare is the agent's status, for prepare.
	Prepare *prepare.Status `json:"prepare,omitempty"`
}

// Error is a refused command.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string {
	return e.Code + ": " + e.Message
}

// Error codes.
const (
	CodeInvalidRequest      = "invalid_request"
	CodeUnknownAgent        = "unknown_agent"
	CodeUnsupportedMode     = "unsupported_mode"
	CodeUnknownConversation = "unknown_conversation"
	CodeTurnRunning         = "turn_running"
	CodeNoTurn              = "no_turn"
	CodeNotSteerable        = "not_steerable"
	CodeNotQueued           = "not_queued"
	CodeUnknownRequest      = "unknown_request"
	CodeAdapterFailed       = "adapter_failed"
	CodeSettingRefused      = "setting_refused"
	CodeInternal            = "internal"
	CodeUpgrade             = "upgrade"
	CodeNotARepository      = "not_a_repository"
	CodeWorktreeFailed      = "worktree_failed"
	CodeWorktreeDirty       = "worktree_dirty"
	CodeUnknownTask         = "unknown_task"
	CodeTaskNotStoppable    = "task_not_stoppable"

	// CodeNotConnected is a tool call while no channel is attached, which
	// the caller may answer offline. CodeDisconnected is one whose channel
	// went before answering: the host may have run it. CodeToolFailed is
	// the host's refusal, CodeToolTimeout no answer in time.
	CodeNotConnected  = "not_connected"
	CodeDisconnected  = "disconnected"
	CodeToolFailed    = "tool_failed"
	CodeToolTimeout   = "tool_timeout"
	CodePrepareFailed = "prepare_failed"

	// CodeNotRunning is the channel's answer while no daemon runs.
	CodeNotRunning = "not_running"
)

// Conversation states. The host keeps the sandbox awake for any but
// idle.
const (
	StateIdle       = "idle"
	StateRunning    = "running"
	StateWaiting    = "waiting"
	StateBackground = "background"
)

// Status is a conversation as the daemon sees it. Tasks are what the agent
// runs in the background, oldest first.
type Status struct {
	ID             string    `json:"id"`
	Agent          string    `json:"agent"`
	AgentSessionID string    `json:"agent_session_id,omitempty"`
	Directory      string    `json:"directory"`
	Worktree       *Worktree `json:"worktree,omitempty"`
	Model          string    `json:"model,omitempty"`
	Mode           string    `json:"mode"`
	Effort         string    `json:"effort,omitempty"`
	OnUnanswered   string    `json:"on_unanswered"`
	Title          string    `json:"title,omitempty"`
	State          string    `json:"state"`
	Turns          int       `json:"turns"`
	Turn           int       `json:"turn,omitempty"`
	Message        string    `json:"message,omitempty"`
	Origin         string    `json:"origin,omitempty"`
	Pending        []string  `json:"pending,omitempty"`
	Queued         []string  `json:"queued,omitempty"`
	Tasks          []Task    `json:"tasks,omitempty"`
	LastEvent      int64     `json:"last_event"`
	AdapterRunning bool      `json:"adapter_running"`
}

// ErrAlreadyRunning is a daemon started while another serves the socket.
var ErrAlreadyRunning = errors.New("lewdev-sandbox's daemon is already running")

// conversationIDPattern keeps ids to what's safe as a directory name.
var conversationIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// Daemon serves every conversation in its sandbox.
type Daemon struct {
	config   Config
	logger   *slog.Logger
	now      func() time.Time
	lookPath func(string) (string, error)
	environ  func() []string
	http     *http.Client

	// executable is this binary's path, which Codex's adapter runs in
	// codex's place; see codexproxy.go.
	executable func() (string, error)

	// version is this build's, the first 12 hex characters of its SHA-256,
	// as the host names its builds.
	version string

	// stop ends Serve, as when a caller expects another build.
	stop context.CancelFunc

	// ctx lives as long as Serve: conversations' uploaders run in it.
	ctx context.Context

	// installMu keeps two adapters from being installed at once.
	installMu sync.Mutex

	// createMu keeps two first prompts for one conversation from making it,
	// or its worktree, twice. It's held while a worktree is made, which can
	// take a while, so it isn't mu.
	createMu sync.Mutex

	mu            sync.Mutex
	conversations map[string]*conversation

	// optionsMu guards options, each agent's reading of its options.
	optionsMu sync.Mutex
	options   map[string]*optionsProbe

	// attachMu guards attachments, the channels attached, oldest first.
	attachMu    sync.Mutex
	attachments []*attachment
}

// NewDaemon returns a daemon for the conversations kept in the config's
// directory, which it loads once it serves the socket.
func NewDaemon(config Config, logger *slog.Logger) (*Daemon, error) {
	if err := os.MkdirAll(config.Dir, 0o700); err != nil {
		return nil, err
	}
	if config.WorktreesDir == "" {
		config.WorktreesDir = filepath.Join(DefaultHome, "worktrees")
	}

	version := EffectiveBuild(config.Build)

	return &Daemon{config: config, logger: logger, now: time.Now, lookPath: defaultLookPath, environ: loginEnvironment, executable: os.Executable, http: &http.Client{}, version: version, conversations: map[string]*conversation{}, options: map[string]*optionsProbe{}}, nil
}

// load reads the conversations kept in the directory. Only the daemon that
// holds the socket may: loading ends the turns left open, which another
// daemon might still be running.
func (d *Daemon) load() error {
	entries, err := os.ReadDir(d.config.Dir)
	if err != nil {
		return err
	}

	d.mu.Lock()
	defer d.mu.Unlock()
	for _, entry := range entries {
		if !entry.IsDir() || !conversationIDPattern.MatchString(entry.Name()) {
			continue
		}
		if d.conversations[entry.Name()] != nil {
			continue
		}
		c, err := loadConversation(d, filepath.Join(d.config.Dir, entry.Name()))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			d.logger.Error("loading a conversation", "conversation", entry.Name(), "error", err)
			continue
		}
		d.conversations[c.meta.ID] = c
		c.mu.Lock()
		c.drainLocked()
		c.mu.Unlock()
	}

	return nil
}

// Serve takes commands on the socket until ctx ends.
func (d *Daemon) Serve(ctx context.Context) error {
	ctx, d.stop = context.WithCancel(ctx)
	defer d.stop()

	if d.config.Lock != "" {
		unlock, err := lockFile(d.config.Lock)
		if err != nil {
			return err
		}
		defer unlock()
	}

	listener, err := listenUnix(d.config.Socket)
	if err != nil {
		return err
	}
	defer os.Remove(d.config.Socket)

	d.ctx = ctx
	if err := d.load(); err != nil {
		listener.Close()
		return err
	}

	go func() {
		<-ctx.Done()
		listener.Close()
	}()

	for {
		conn, err := listener.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		go d.serveConn(conn)
	}
}

// listenUnix listens on the socket, taking it over from a daemon that died
// without removing it, but not from one still running.
func listenUnix(path string) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if _, err := os.Stat(path); err == nil {
		if conn, err := net.DialTimeout("unix", path, time.Second); err == nil {
			conn.Close()
			return nil, ErrAlreadyRunning
		}
		os.Remove(path)
	}

	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, err
	}

	return listener, nil
}

func (d *Daemon) serveConn(conn net.Conn) {
	defer conn.Close()

	conn.SetReadDeadline(time.Now().Add(30 * time.Second))
	reader := bufio.NewReader(conn)
	line, err := reader.ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return
	}
	conn.SetReadDeadline(time.Time{})

	var request Request
	response := Response{}
	if err := json.Unmarshal(line, &request); err != nil {
		response.Error = &Error{Code: CodeInvalidRequest, Message: "The request isn't valid JSON."}
	} else if request.Command == CommandAttach {
		d.serveAttach(conn, reader)
		return
	} else {
		response = d.handle(request)
	}

	data, _ := json.Marshal(response)
	conn.Write(append(data, '\n'))
}

// handle runs one command.
func (d *Daemon) handle(request Request) Response {
	if request.Version != "" && d.version != "" && request.Version != d.version && d.idle() {
		d.logger.Info("stopping for another build of lewdev-sandbox", "version", d.version, "wanted", request.Version)
		d.stop()
		return failure(&Error{Code: CodeUpgrade, Message: "This lewdev-sandbox is another build, and is stopping for the one asked for. Start it, and send the command again."})
	}

	if request.Command == CommandStatus && request.Conversation == "" {
		return Response{OK: true, Conversations: d.statuses()}
	}
	if request.Command == CommandOptions {
		return d.optionsResponse(request)
	}
	if request.Command == CommandToolCall {
		return d.toolCall(request)
	}
	if request.Command == CommandPrepare {
		return d.prepare(request)
	}

	if !conversationIDPattern.MatchString(request.Conversation) {
		return failure(&Error{Code: CodeInvalidRequest, Message: "conversation must be an id of letters, digits, _ and -."})
	}

	if request.Command == CommandPrompt {
		c, err := d.conversationFor(request)
		if err != nil {
			return failure(err)
		}
		result, err := c.prompt(request)
		if err != nil {
			return failure(err)
		}
		status := c.status()
		return Response{OK: true, Turn: result.turn, Queued: result.queued, Steered: result.steered, Conversation: &status, Worktree: status.Worktree}
	}
	if request.Command == CommandRemoveWorktree {
		if err := d.removeWorktree(d.context(), request); err != nil {
			return failure(err)
		}
		return Response{OK: true}
	}

	d.mu.Lock()
	c := d.conversations[request.Conversation]
	d.mu.Unlock()
	if c == nil {
		return failure(&Error{Code: CodeUnknownConversation, Message: fmt.Sprintf("There's no conversation %s in this sandbox.", request.Conversation)})
	}

	var err error
	switch request.Command {
	case CommandStatus:
	case CommandSteer:
		result, err := c.steerQueued(request.Message)
		if err != nil {
			return failure(err)
		}
		status := c.status()
		return Response{OK: true, Turn: result.turn, Queued: result.queued, Steered: result.steered, Conversation: &status}
	case CommandCancel:
		err = c.cancel(request.Message)
	case CommandReply:
		err = c.reply(request)
	case CommandStopTask:
		err = c.stopTask(request.Task)
	case CommandConfigure:
		err = c.configure(request)
	case CommandClose:
		<-c.shutdown()
	case CommandDelete:
		<-c.shutdown()
		d.mu.Lock()
		delete(d.conversations, request.Conversation)
		d.mu.Unlock()
		c.log.close()
		if err := os.RemoveAll(c.dir); err != nil {
			return failure(&Error{Code: CodeInternal, Message: err.Error()})
		}
		return Response{OK: true}
	default:
		return failure(&Error{Code: CodeInvalidRequest, Message: fmt.Sprintf("There's no command %q.", request.Command)})
	}
	if err != nil {
		return failure(err)
	}

	status := c.status()
	return Response{OK: true, Conversation: &status}
}

// conversationFor finds a prompt's conversation, or makes it for its first
// prompt, with its worktree when the prompt asks for one.
func (d *Daemon) conversationFor(request Request) (*conversation, error) {
	if c, err := d.existingConversation(request); c != nil || err != nil {
		return c, err
	}

	d.createMu.Lock()
	defer d.createMu.Unlock()
	if c, err := d.existingConversation(request); c != nil || err != nil {
		return c, err
	}

	spec, err := specFor(request.Agent)
	if err != nil {
		return nil, &Error{Code: CodeUnknownAgent, Message: err.Error()}
	}
	mode := valueOr(request.Mode, spec.defaultMode)
	if err := spec.checkMode(request.Agent, mode); err != nil {
		return nil, &Error{Code: CodeUnsupportedMode, Message: err.Error()}
	}
	directory := valueOr(request.Directory, defaultDirectory)
	if !filepath.IsAbs(directory) {
		return nil, &Error{Code: CodeInvalidRequest, Message: "directory must be an absolute path."}
	}
	if err := checkOnUnanswered(request.OnUnanswered); err != nil {
		return nil, err
	}
	meta := conversationMeta{
		ID:             request.Conversation,
		Agent:          request.Agent,
		AgentSessionID: request.AgentSessionID,
		Directory:      filepath.Clean(directory),
		Instructions:   request.Instructions,
		Model:          request.Model,
		Mode:           mode,
		Effort:         request.Effort,
		OnUnanswered:   valueOr(request.OnUnanswered, defaultOnUnanswered),
		CreatedAt:      d.now().UTC(),
	}
	if request.Worktree != nil {
		// A prompt that would be refused leaves no worktree behind.
		if _, err := promptBlocks(request.Prompt); err != nil {
			return nil, &Error{Code: CodeInvalidRequest, Message: err.Error()}
		}
		worktree, err := d.addWorktree(d.context(), meta.ID, meta.Directory, *request.Worktree)
		if err != nil {
			return nil, err
		}
		meta.Worktree = worktree
		meta.Directory = worktree.Directory
	}

	c, err := newConversation(d, meta)
	if err != nil {
		return nil, &Error{Code: CodeInternal, Message: err.Error()}
	}
	d.mu.Lock()
	d.conversations[c.meta.ID] = c
	d.mu.Unlock()

	return c, nil
}

// existingConversation is a prompt's conversation when the daemon has it.
func (d *Daemon) existingConversation(request Request) (*conversation, error) {
	d.mu.Lock()
	defer d.mu.Unlock()

	c := d.conversations[request.Conversation]
	if c != nil && request.Agent != "" && request.Agent != c.meta.Agent {
		return nil, &Error{Code: CodeInvalidRequest, Message: fmt.Sprintf("The conversation is with %s, not %s.", c.meta.Agent, request.Agent)}
	}

	return c, nil
}

// context is the daemon's, which lives as long as Serve, for work a command
// does itself, such as running git.
func (d *Daemon) context() context.Context {
	if d.ctx == nil {
		return context.Background()
	}

	return d.ctx
}

func (d *Daemon) statuses() []Status {
	d.mu.Lock()
	conversations := make([]*conversation, 0, len(d.conversations))
	for _, c := range d.conversations {
		conversations = append(conversations, c)
	}
	d.mu.Unlock()

	statuses := make([]Status, 0, len(conversations))
	for _, c := range conversations {
		statuses = append(statuses, c.status())
	}
	sort.Slice(statuses, func(i, j int) bool { return statuses[i].ID < statuses[j].ID })

	return statuses
}

// idle says whether no conversation is in a turn, waiting, or has work in
// the background, so the daemon can stop without cutting anything short.
func (d *Daemon) idle() bool {
	d.mu.Lock()
	conversations := make([]*conversation, 0, len(d.conversations))
	for _, c := range d.conversations {
		conversations = append(conversations, c)
	}
	d.mu.Unlock()

	for _, c := range conversations {
		c.mu.Lock()
		active := c.activeLocked()
		c.mu.Unlock()
		if active {
			return false
		}
	}

	return true
}

// EffectiveBuild is the build a daemon or channel reports: the release
// version it was built with, or for a dev build its executable's hash, so
// the channel and the daemon of one binary always agree.
func EffectiveBuild(build string) string {
	if build == "" || build == "dev" {
		return buildVersion()
	}

	return build
}

// buildVersion is this build's version: the first 12 hex characters of its
// executable's SHA-256, or empty when it can't be read.
func buildVersion() string {
	path, err := os.Executable()
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)

	return hex.EncodeToString(sum[:6])
}

// Shutdown stops every adapter, ending the turns they were in as
// interrupted, and waits a little for them to go.
func (d *Daemon) Shutdown() {
	d.mu.Lock()
	conversations := make([]*conversation, 0, len(d.conversations))
	for _, c := range d.conversations {
		conversations = append(conversations, c)
	}
	d.mu.Unlock()

	var waits []<-chan struct{}
	for _, c := range conversations {
		waits = append(waits, c.shutdown())
	}
	deadline := time.After(adapterStopGrace + time.Second)
	for _, wait := range waits {
		select {
		case <-wait:
		case <-deadline:
			return
		}
	}
}

func failure(err error) Response {
	var coded *Error
	if !errors.As(err, &coded) {
		coded = &Error{Code: CodeInternal, Message: err.Error()}
	}

	return Response{Error: coded}
}

// ErrNotRunning is a call when no daemon serves the socket.
var ErrNotRunning = errors.New("lewdev-sandbox's daemon isn't running")

// Dial connects to the daemon on socket, or answers ErrNotRunning.
func Dial(ctx context.Context, socket string) (net.Conn, error) {
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "unix", socket)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ECONNREFUSED) {
			return nil, ErrNotRunning
		}
		return nil, err
	}

	return conn, nil
}

// Call sends one command to the daemon on socket and returns its answer.
func Call(ctx context.Context, socket string, request Request) (Response, error) {
	conn, err := Dial(ctx, socket)
	if err != nil {
		return Response{}, err
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		conn.SetDeadline(deadline)
	}

	data, err := json.Marshal(request)
	if err != nil {
		return Response{}, err
	}
	if _, err := conn.Write(append(data, '\n')); err != nil {
		return Response{}, err
	}

	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil && len(line) == 0 {
		return Response{}, fmt.Errorf("reading lewdev-sandbox's answer: %w", err)
	}
	var response Response
	if err := json.Unmarshal(line, &response); err != nil {
		return Response{}, fmt.Errorf("reading lewdev-sandbox's answer: %w", err)
	}

	return response, nil
}

// defaultOptionsWait is how long options waits for an agent's options to be
// read, within the host's time for a request.
const defaultOptionsWait = 10 * time.Second

// optionsResponse reads the agents' options, or the one agent's, at once.
func (d *Daemon) optionsResponse(request Request) Response {
	names := sortedKeys(agents)
	if request.Agent != "" {
		if _, err := specFor(request.Agent); err != nil {
			return failure(&Error{Code: CodeUnknownAgent, Message: err.Error()})
		}
		names = []string{request.Agent}
	}
	wait := defaultOptionsWait
	if request.WaitSeconds > 0 {
		wait = time.Duration(request.WaitSeconds) * time.Second
	}

	states := make([]OptionsState, len(names))
	var wg sync.WaitGroup
	for i, name := range names {
		wg.Add(1)
		go func() {
			defer wg.Done()
			states[i] = d.agentOptions(name, wait)
		}()
	}
	wg.Wait()

	return Response{OK: true, Options: states}
}
