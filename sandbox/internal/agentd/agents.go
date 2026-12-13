package agentd

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"slices"
	"sort"
	"strings"
	"time"
)

// Agents, named as the app's App\Enums\Profile\Agent names them.
const (
	AgentClaudeCode = "claude-code"
	AgentCodex      = "codex"
	AgentOpenCode   = "opencode"
)

// lewdev's modes, in plain words. Each agent maps them onto its own.
const (
	ModeDefault     = "default"
	ModeAcceptEdits = "accept_edits"
	ModePlan        = "plan"
	ModeAuto        = "auto"
	ModeBypass      = "bypass"
)

// agentSpec is what differs between agents.
type agentSpec struct {
	// defaultMode is the mode a conversation starts in when none is asked
	// for.
	defaultMode string

	// modes maps each lewdev mode the agent supports onto the adapter's
	// config options to set.
	modes map[string]map[string]string

	// effort is the config option that sets the reasoning effort.
	effort string

	// fast is the config option that turns the agent's fast mode on and
	// off, for an agent that has one.
	fast string

	// hiddenCommands are slash commands not passed on: ones that would sign
	// the agent out of the login lewdev set up.
	hiddenCommands []string

	// sessionMeta is the _meta a session is opened with.
	sessionMeta map[string]any

	// instructions is how the adapter takes a conversation's instructions
	// for the end of the agent's system prompt.
	instructions string

	// output is how the adapter takes a turn's output schema, the JSON
	// Schema the agent's answer must match.
	output string

	// cliEnv is the variable that points the adapter at the agent's CLI,
	// which prepare installed, rather than the one it bundles.
	cliEnv string
}

// Ways an adapter takes a conversation's instructions, each kept for the
// agent's own system prompt rather than in place of it, and applied to
// every session it opens, new or resumed. See the app's docs/acp.md.
const (
	// instructionsSystemPrompt is ACP's systemPrompt on session/new and
	// session/resume, in append mode. Claude's adapter makes it the Agent
	// SDK's preset system prompt with the text appended, as Claude Code's
	// --append-system-prompt does, and still loads CLAUDE.md files.
	instructionsSystemPrompt = "system_prompt"

	// instructionsCodexConfig is Codex's developer_instructions in
	// CODEX_CONFIG, the JSON object Codex's adapter merges into the config
	// of each thread it starts or resumes. Each conversation has an adapter
	// of its own, so it's that conversation's alone, and Codex's config.toml
	// is left as it is. AGENTS.md files still load.
	instructionsCodexConfig = "codex_config"
)

// Ways an adapter takes a turn's output schema. Either way the agent works
// as it always does, and its answer, at the turn's end, is JSON matching the
// schema. See the app's docs/acp.md.
const (
	// outputFormat is the Agent SDK's outputFormat, which Claude's adapter
	// takes from _meta.claudeCode.options as it opens a session. Claude then
	// ends each turn with a StructuredOutput tool call, which it checks
	// against the schema, and its result message carries the output. It's
	// the session's, not a turn's, so a turn with another schema, or none,
	// opens the session again, which starts Claude's process again.
	outputFormat = "output_format"

	// outputTurnSchema is Codex's outputSchema on turn/start, which constrains
	// the turn's final message to the schema. codex-acp never sends one, so
	// lewdev-sandbox stands in for codex at CODEX_PATH to add it (see
	// codexproxy.go), and the output is the turn's last message.
	outputTurnSchema = "turn_schema"
)

// agents are the agents the daemon runs.
var agents = map[string]agentSpec{
	AgentClaudeCode: {
		defaultMode: ModeDefault,
		modes: map[string]map[string]string{
			ModeDefault:     {"mode": "default"},
			ModeAcceptEdits: {"mode": "acceptEdits"},
			ModePlan:        {"mode": "plan"},
			ModeAuto:        {"mode": "auto"},
			ModeBypass:      {"mode": "bypassPermissions"},
		},
		effort:         "effort",
		hiddenCommands: []string{"login", "logout"},
		// Claude's own messages about its background tasks, which its
		// adapter otherwise keeps to itself; see tasks.go.
		sessionMeta: map[string]any{"claudeCode": map[string]any{"emitRawSDKMessages": []any{
			map[string]any{"type": "system", "subtype": "task_started"},
			map[string]any{"type": "system", "subtype": "task_updated"},
			map[string]any{"type": "system", "subtype": "task_progress"},
			map[string]any{"type": "system", "subtype": "task_notification"},
			map[string]any{"type": "system", "subtype": "background_tasks_changed"},
			// Each turn's result, which carries its structured output.
			map[string]any{"type": "result"},
		}}},
		instructions: instructionsSystemPrompt,
		output:       outputFormat,
		cliEnv:       "CLAUDE_CODE_EXECUTABLE",
	},
	// Codex's own sandbox (bubblewrap) can't start under gVisor, so only
	// its full-access mode runs commands. Its approvals wait for a mode
	// that asks first without that sandbox; see the app's docs/acp.md.
	AgentCodex: {
		defaultMode: ModeBypass,
		modes: map[string]map[string]string{
			ModeBypass: {"mode": "agent-full-access", "collaboration_mode": "default"},
			ModePlan:   {"mode": "agent-full-access", "collaboration_mode": "plan"},
		},
		effort:         "reasoning_effort",
		fast:           "fast-mode",
		hiddenCommands: []string{"login", "logout"},
		instructions:   instructionsCodexConfig,
		output:         outputTurnSchema,
		cliEnv:         "CODEX_PATH",
	},
	// OpenCode is its own adapter (`opencode acp`), driven as ACP alone:
	// no modes, settings or output schemas of its own here. Instructions go
	// through ACP's systemPrompt, which a turn needs it to offer.
	AgentOpenCode: {
		defaultMode:  ModeDefault,
		modes:        map[string]map[string]string{ModeDefault: {}},
		instructions: instructionsSystemPrompt,
	},
}

// specFor returns an agent's spec, or an error naming the agents there are.
func specFor(agent string) (agentSpec, error) {
	spec, ok := agents[agent]
	if !ok {
		return agentSpec{}, fmt.Errorf("there's no agent %q; the agents are %s", agent, strings.Join(sortedKeys(agents), ", "))
	}

	return spec, nil
}

// openMeta is the _meta a session is opened with, with the output schema
// its turns are to answer in, for an adapter that takes it there.
func (s agentSpec) openMeta(schema json.RawMessage) map[string]any {
	if s.sessionMeta == nil {
		return nil
	}
	meta := maps.Clone(s.sessionMeta)
	if s.output == outputFormat && len(schema) > 0 {
		claude, _ := meta["claudeCode"].(map[string]any)
		claude = maps.Clone(claude)
		claude["options"] = map[string]any{"outputFormat": map[string]any{"type": "json_schema", "schema": schema}}
		meta["claudeCode"] = claude
	}

	return meta
}

// checkMode refuses a mode the agent doesn't support.
func (s agentSpec) checkMode(agent, mode string) error {
	if _, ok := s.modes[mode]; ok {
		return nil
	}

	return fmt.Errorf("%s has no mode %q; its modes are %s", agent, mode, strings.Join(sortedKeys(s.modes), ", "))
}

// settings returns the config options to set for a conversation's mode,
// model, effort and fast mode.
func (s agentSpec) settings(mode, model, effort string, fast *bool) map[string]string {
	settings := map[string]string{}
	for id, value := range s.modes[mode] {
		settings[id] = value
	}
	if model != "" {
		settings["model"] = model
	}
	if effort != "" && s.effort != "" {
		settings[s.effort] = effort
	}
	if fast != nil && s.fast != "" {
		settings[s.fast] = map[bool]string{true: "on", false: "off"}[*fast]
	}

	return settings
}

// modeFrom returns the lewdev mode the adapter's current config options
// amount to, or the adapter's own mode when they're none of them, as after
// an approved plan picks a mode lewdev doesn't name.
func (s agentSpec) modeFrom(current map[string]string) string {
	matches := func(mode string) bool {
		for id, value := range s.modes[mode] {
			if current[id] != value {
				return false
			}
		}
		return true
	}

	if matches(s.defaultMode) {
		return s.defaultMode
	}
	for _, mode := range sortedKeys(s.modes) {
		if matches(mode) {
			return mode
		}
	}

	return current["mode"]
}

// adapterEnv returns the environment an adapter runs with: the daemon's,
// with the agents pointed at the template's own binaries.
func adapterEnv(environ []string, lookPath func(string) (string, error)) []string {
	env := map[string]string{}
	var order []string
	for _, entry := range environ {
		key, value, _ := strings.Cut(entry, "=")
		if _, seen := env[key]; !seen {
			order = append(order, key)
		}
		env[key] = value
	}
	set := func(key, value string) {
		if _, seen := env[key]; !seen {
			order = append(order, key)
		}
		env[key] = value
	}

	// The adapters bundle their own agents; run the template's, so the
	// version the template pins is the one that runs.
	if env["CLAUDE_CODE_EXECUTABLE"] == "" {
		if path, err := lookPath("claude"); err == nil {
			set("CLAUDE_CODE_EXECUTABLE", path)
		}
	}
	if env["CODEX_PATH"] == "" {
		if path, err := lookPath("codex"); err == nil {
			set("CODEX_PATH", path)
		}
	}

	// Sandboxes run as root, and Claude refuses bypass mode as root
	// without this.
	set("IS_SANDBOX", "1")

	// A subscription's token loses to any API key, which would bill the
	// API instead; a consumer's own env could have added one.
	if env["CLAUDE_CODE_OAUTH_TOKEN"] != "" {
		delete(env, "ANTHROPIC_API_KEY")
		delete(env, "ANTHROPIC_AUTH_TOKEN")
	}

	out := make([]string, 0, len(env))
	for _, key := range order {
		if value, ok := env[key]; ok {
			out = append(out, key+"="+value)
		}
	}

	return out
}

// withCodexInstructions returns environ with instructions as Codex's
// developer_instructions in CODEX_CONFIG, added to the config the
// environment had there. Config there that isn't a JSON object is refused,
// as Codex's adapter would fail on it anyway.
func withCodexInstructions(environ []string, instructions string) ([]string, error) {
	config := map[string]any{}
	out := make([]string, 0, len(environ)+1)
	for _, entry := range environ {
		key, value, _ := strings.Cut(entry, "=")
		if key != "CODEX_CONFIG" {
			out = append(out, entry)
			continue
		}
		if strings.TrimSpace(value) == "" {
			continue
		}
		if err := json.Unmarshal([]byte(value), &config); err != nil || config == nil {
			return nil, fmt.Errorf("CODEX_CONFIG must be a JSON object, to add the conversation's instructions to it")
		}
	}
	config["developer_instructions"] = instructions
	encoded, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}

	return append(out, "CODEX_CONFIG="+string(encoded)), nil
}

// withCodexProxy returns environ with self, lewdev-sandbox, at CODEX_PATH,
// standing in for the codex there, so it can add a turn's output schema;
// see codexproxy.go. It says whether it did: without a codex at CODEX_PATH,
// as when the adapter runs its own bundled one, environ is left as it was.
func withCodexProxy(environ []string, self, schemaFile string) ([]string, bool) {
	real := ""
	for _, entry := range environ {
		if key, value, _ := strings.Cut(entry, "="); key == "CODEX_PATH" {
			real = value
		}
	}
	if real == "" || self == "" {
		return environ, false
	}

	out := withoutEnv(environ, "CODEX_PATH", CodexProxyEnv, CodexOutputSchemaEnv)

	return append(out, "CODEX_PATH="+self, CodexProxyEnv+"="+real, CodexOutputSchemaEnv+"="+schemaFile), true
}

// withEnvFile returns environ with the settings in the file at path, over
// what it had: the credentials the host writes to /run/lewdev/env, as
// KEY=VALUE lines a shell could source. The file is read each time an
// adapter starts, as the login environment is, so credentials synced since
// reach the next adapter. Without the file, environ is left as it is.
func withEnvFile(environ []string, path string) []string {
	if path == "" {
		return environ
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return environ
	}

	settings := map[string]string{}
	var order []string
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		line = strings.TrimPrefix(line, "export ")
		key, value, ok := strings.Cut(line, "=")
		if !ok || key == "" || strings.HasPrefix(key, "#") || strings.ContainsAny(key, " \t") {
			continue
		}
		if _, seen := settings[key]; !seen {
			order = append(order, key)
		}
		settings[key] = unquote(value)
	}
	if len(settings) == 0 {
		return environ
	}

	out := make([]string, 0, len(environ)+len(order))
	for _, entry := range environ {
		key, _, _ := strings.Cut(entry, "=")
		if _, replaced := settings[key]; !replaced {
			out = append(out, entry)
		}
	}
	for _, key := range order {
		out = append(out, key+"="+settings[key])
	}

	return out
}

// unquote takes a shell value out of its quotes: '…' as it is, "…" with
// its escapes.
func unquote(value string) string {
	if len(value) >= 2 {
		switch {
		case value[0] == '\'' && value[len(value)-1] == '\'':
			return strings.ReplaceAll(value[1:len(value)-1], `'\''`, "'")
		case value[0] == '"' && value[len(value)-1] == '"':
			inner := value[1 : len(value)-1]
			var out strings.Builder
			for i := 0; i < len(inner); i++ {
				if inner[i] == '\\' && i+1 < len(inner) && strings.IndexByte("\"\\$`", inner[i+1]) >= 0 {
					i++
				}
				out.WriteByte(inner[i])
			}
			return out.String()
		}
	}

	return value
}

// loginEnvironment is the environment a login shell has: the daemon's, with
// what the image's /etc/profile.d and lewdev's setup add, such as the
// profile's Claude token. It's read each time an adapter starts, so a login
// set up again since the daemon started is the one used. Without a shell to
// ask, it's the daemon's own.
func loginEnvironment() []string {
	for _, shell := range []string{"/bin/bash", "/bin/sh"} {
		if _, err := os.Stat(shell); err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		output, err := exec.CommandContext(ctx, shell, "-lc", "env -0").Output()
		cancel()
		if err != nil {
			continue
		}

		var environ []string
		for _, entry := range strings.Split(string(output), "\x00") {
			if strings.Contains(entry, "=") {
				environ = append(environ, entry)
			}
		}
		if len(environ) > 0 {
			return append(os.Environ(), environ...)
		}
	}

	return os.Environ()
}

// defaultLookPath finds a binary on the daemon's PATH.
var defaultLookPath = exec.LookPath

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)

	return keys
}

// visibleCommands drops the hidden ones from an adapter's slash commands.
func (s agentSpec) visibleCommands(commands []any) []any {
	visible := make([]any, 0, len(commands))
	for _, command := range commands {
		entry, ok := command.(map[string]any)
		if !ok {
			continue
		}
		name, _ := entry["name"].(string)
		if slices.Contains(s.hiddenCommands, name) {
			continue
		}
		visible = append(visible, map[string]any{"name": name, "description": entry["description"]})
	}

	return visible
}
