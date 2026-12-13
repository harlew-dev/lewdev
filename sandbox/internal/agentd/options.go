package agentd

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode"
)

// optionsRetry is how long a failed probe of an agent's options is kept
// before it's tried again.
const optionsRetry = time.Minute

// AgentOptions is what an agent offers, as its adapter reports it in a new
// session: its models, each with its thinking levels, and whether it has a
// fast mode. Values the adapter calls "default" are left out, as leaving a
// setting unset asks for the agent's default.
type AgentOptions struct {
	Agent  string        `json:"agent"`
	Models []ModelOption `json:"models"`
	// Efforts are the thinking levels of the model a new session starts
	// with, which leaving the model unset asks for.
	Efforts []Choice `json:"efforts"`
	// Model and Effort are what a new session starts with.
	Model  string `json:"model,omitempty"`
	Effort string `json:"effort,omitempty"`
	// FastMode says whether the agent has a fast mode, the fast setting.
	FastMode bool `json:"fast_mode"`
	// Modes are lewdev's modes the agent supports.
	Modes []string `json:"modes"`
	// Key is what the options were read from, so they're read again once
	// the adapter or the agent's CLI changes.
	Key string `json:"key"`
}

// ModelOption is one of an agent's models.
type ModelOption struct {
	Value   string   `json:"value"`
	Label   string   `json:"label"`
	Efforts []Choice `json:"efforts"`
}

// Choice is one value a setting can take.
type Choice struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

// OptionsState is where reading an agent's options stands.
type OptionsState struct {
	Agent   string        `json:"agent"`
	Status  string        `json:"status"`
	Options *AgentOptions `json:"options,omitempty"`
	Error   string        `json:"error,omitempty"`
}

// Options statuses.
const (
	OptionsReady   = "ready"
	OptionsLoading = "loading"
	OptionsFailed  = "failed"
)

// optionsProbe is one reading of an agent's options, done once done closes.
type optionsProbe struct {
	done    chan struct{}
	options *AgentOptions
	err     error
	at      time.Time
}

// sessionConfigOption is an adapter's setting with the values it can take,
// as ACP's session/new and session/set_config_option give them.
type sessionConfigOption struct {
	ID           string         `json:"id"`
	Category     string         `json:"category"`
	CurrentValue any            `json:"currentValue"`
	Options      []configChoice `json:"options"`
}

// configChoice is a value, or a group of them.
type configChoice struct {
	Value   string         `json:"value"`
	Name    string         `json:"name"`
	Options []configChoice `json:"options"`
}

func (o sessionConfigOption) choices() []Choice {
	var choices []Choice
	var add func([]configChoice)
	add = func(options []configChoice) {
		for _, option := range options {
			if len(option.Options) > 0 {
				add(option.Options)
				continue
			}
			if option.Value != "" && option.Value != "default" {
				choices = append(choices, Choice{Value: option.Value, Label: valueOr(option.Name, option.Value)})
			}
		}
	}
	add(o.Options)

	return choices
}

func (o sessionConfigOption) current() string {
	if o.CurrentValue == nil {
		return ""
	}
	value := fmt.Sprint(o.CurrentValue)
	if value == "default" {
		return ""
	}

	return value
}

func findConfigOption(options []sessionConfigOption, id string) (sessionConfigOption, bool) {
	for _, option := range options {
		if option.ID == id {
			return option, true
		}
	}

	return sessionConfigOption{}, false
}

// agentOptions reads an agent's options, or gives those read before while
// the adapter and its CLI are the same. It waits up to wait for a reading
// under way, then reports it as loading; a failed one is tried again after
// optionsRetry.
func (d *Daemon) agentOptions(agent string, wait time.Duration) OptionsState {
	spec, err := specFor(agent)
	if err != nil {
		return OptionsState{Agent: agent, Status: OptionsFailed, Error: err.Error()}
	}

	d.optionsMu.Lock()
	probe := d.options[agent]
	if probe == nil {
		if saved := d.savedOptions(agent); saved != nil {
			probe = &optionsProbe{done: closedChannel(), options: saved, at: d.now()}
			d.options[agent] = probe
		}
	}
	if probe != nil && isClosed(probe.done) {
		stale := probe.err == nil && probe.options.Key != d.optionsKey(agent)
		retry := probe.err != nil && d.now().Sub(probe.at) >= optionsRetry
		if stale || retry {
			probe = nil
		}
	}
	if probe == nil {
		probe = &optionsProbe{done: make(chan struct{}), at: d.now()}
		d.options[agent] = probe
		go d.probeOptions(agent, spec, probe)
	}
	d.optionsMu.Unlock()

	select {
	case <-probe.done:
	case <-time.After(wait):
		return OptionsState{Agent: agent, Status: OptionsLoading}
	}
	if probe.err != nil {
		return OptionsState{Agent: agent, Status: OptionsFailed, Error: probe.err.Error()}
	}

	return OptionsState{Agent: agent, Status: OptionsReady, Options: probe.options}
}

// probeOptions reads an agent's options from its adapter: a session in a
// scratch directory, switched to each model in turn for its thinking
// levels. Nothing is prompted, so it costs nothing. Ready options are kept
// on disk for the next daemon.
func (d *Daemon) probeOptions(agent string, spec agentSpec, probe *optionsProbe) {
	defer close(probe.done)

	options, err := d.readOptions(agent, spec)
	if err != nil {
		probe.err = err
		d.logger.Warn("reading an agent's options", "agent", agent, "error", err)
		return
	}
	probe.options = options

	if data, err := json.Marshal(options); err == nil {
		_ = os.WriteFile(filepath.Join(d.config.Dir, "options-"+agent+".json"), data, 0o600)
	}
}

func (d *Daemon) readOptions(agent string, spec agentSpec) (*AgentOptions, error) {
	args, err := d.adapterCommand(agent)
	if err != nil {
		return nil, err
	}
	command := args[0]
	scratch := filepath.Join(os.TempDir(), "lewdev-sandbox-options-"+agent)
	if err := os.MkdirAll(scratch, 0o700); err != nil {
		return nil, err
	}
	env := d.adapterEnviron(agent)
	defer func() {
		os.RemoveAll(scratch)
		removeClaudeProject(env, scratch)
	}()

	stderr, err := os.OpenFile(filepath.Join(d.config.Dir, "options-"+agent+".log"), os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, err
	}
	defer stderr.Close()

	cmd := exec.Command(command, args[1:]...)
	cmd.Dir = scratch
	cmd.Env = env
	cmd.Stderr = stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("starting %s: %w", command, err)
	}
	defer func() {
		stdin.Close()
		syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		exited := make(chan struct{})
		go func() { cmd.Wait(); close(exited) }()
		select {
		case <-exited:
		case <-time.After(adapterStopGrace):
			syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
	}()

	var rpc *rpcConn
	rpc = newRPCConn(stdout, stdin, rpcHandlers{
		notification: func(string, json.RawMessage) {},
		request: func(id json.RawMessage, method string, _ json.RawMessage) {
			rpc.respondError(id, -32601, "lewdev-sandbox is only reading the agent's options")
		},
	})

	ctx, cancel := context.WithTimeout(context.Background(), adapterStartTimeout)
	defer cancel()
	if err := rpc.call(ctx, "initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{"fs": map[string]any{"readTextFile": false, "writeTextFile": false}, "terminal": false},
		"clientInfo":         map[string]any{"name": "lewdev-sandbox", "version": Version},
	}, nil); err != nil {
		return nil, fmt.Errorf("starting %s: %w", command, err)
	}

	var session struct {
		SessionID     string                `json:"sessionId"`
		ConfigOptions []sessionConfigOption `json:"configOptions"`
	}
	if err := rpc.call(ctx, "session/new", map[string]any{"cwd": scratch, "mcpServers": []any{}}, &session); err != nil {
		return nil, fmt.Errorf("opening a session with the agent: %w", err)
	}

	options := &AgentOptions{Agent: agent, Modes: sortedKeys(spec.modes), Key: d.optionsKey(agent)}
	effortOption, _ := findConfigOption(session.ConfigOptions, spec.effort)
	options.Effort = effortOption.current()
	if spec.fast != "" {
		_, options.FastMode = findConfigOption(session.ConfigOptions, spec.fast)
	}
	modelOption, ok := findConfigOption(session.ConfigOptions, "model")
	if !ok {
		options.Efforts = effortOption.choices()
		return options, nil
	}
	options.Model = modelOption.current()
	defaultEfforts := effortOption.choices()
	options.Efforts = defaultEfforts

	for _, model := range modelOption.choices() {
		efforts := defaultEfforts
		// Switching models gives the model's own thinking levels.
		var result struct {
			ConfigOptions []sessionConfigOption `json:"configOptions"`
		}
		settingCtx, settingCancel := context.WithTimeout(context.Background(), adapterSettingTimeout)
		err := rpc.call(settingCtx, "session/set_config_option", map[string]any{"sessionId": session.SessionID, "configId": "model", "value": model.Value}, &result)
		settingCancel()
		if err == nil {
			if effort, ok := findConfigOption(result.ConfigOptions, spec.effort); ok {
				efforts = effort.choices()
			} else if len(result.ConfigOptions) > 0 {
				efforts = nil
			}
		}
		options.Models = append(options.Models, ModelOption{Value: model.Value, Label: model.Label, Efforts: efforts})
	}

	return options, nil
}

// savedOptions reads the options a daemon kept on disk, while they're the
// adapter's and CLI's of now.
func (d *Daemon) savedOptions(agent string) *AgentOptions {
	data, err := os.ReadFile(filepath.Join(d.config.Dir, "options-"+agent+".json"))
	if err != nil {
		return nil
	}
	var options AgentOptions
	if json.Unmarshal(data, &options) != nil || options.Key != d.optionsKey(agent) {
		return nil
	}

	return &options
}

// optionsKey names the adapter and CLI an agent's options come from: their
// paths and when they last changed. It's empty while the adapter isn't
// installed.
func (d *Daemon) optionsKey(agent string) string {
	adapter, ok := d.installedAdapter(agent)
	if !ok {
		return ""
	}
	key := stamp(adapter[0])
	if cli, ok := d.preparedCLI(agent); ok {
		key += "|" + stamp(cli)
	}

	return key
}

// agentCLIs are the commands each agent's CLI runs as.
var agentCLIs = map[string]string{AgentClaudeCode: "claude", AgentCodex: "codex", AgentOpenCode: "opencode"}

// stamp is a file's real path and when it last changed.
func stamp(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		path = resolved
	}
	info, err := os.Stat(path)
	if err != nil {
		return path
	}

	return fmt.Sprintf("%s@%d", path, info.ModTime().UnixNano())
}

func closedChannel() chan struct{} {
	done := make(chan struct{})
	close(done)

	return done
}

func isClosed(done chan struct{}) bool {
	select {
	case <-done:
		return true
	default:
		return false
	}
}

// removeClaudeProject removes what Claude keeps for a directory it was
// started in, ~/.claude/projects/<the path, with all but letters and digits
// as ->, so reading its options leaves nothing behind.
func removeClaudeProject(env []string, dir string) {
	config := ""
	home := ""
	for _, entry := range env {
		key, value, _ := strings.Cut(entry, "=")
		switch key {
		case "CLAUDE_CONFIG_DIR":
			config = value
		case "HOME":
			home = value
		}
	}
	if config == "" {
		if home == "" {
			return
		}
		config = filepath.Join(home, ".claude")
	}

	name := strings.Map(func(r rune) rune {
		if r < 128 && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			return r
		}
		return '-'
	}, dir)
	os.RemoveAll(filepath.Join(config, "projects", name))
}
