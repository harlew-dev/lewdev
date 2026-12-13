package agentd

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"slices"
	"strings"
	"syscall"
)

// Codex's app-server takes a JSON Schema for a turn's final message, as
// turn/start's outputSchema, but codex-acp never sends one for the client's
// turns. So lewdev-sandbox stands in for codex at the adapter's CODEX_PATH:
// run with CodexProxyEnv naming the real codex, it runs that with the same
// arguments and, for app-server, adds the schema in the file
// CodexOutputSchemaEnv names to each turn/start of the conversation's thread
// that has none. The conversation writes the file before a turn with an
// output schema and removes it after. See the app's docs/acp.md.
const (
	CodexProxyEnv        = "LEWDEV_AGENTD_CODEX"
	CodexOutputSchemaEnv = "LEWDEV_AGENTD_CODEX_OUTPUT_SCHEMA"
)

// codexOutputSchema is what the conversation writes for the proxy: the
// thread whose turns take the schema, and the schema.
type codexOutputSchema struct {
	Thread string          `json:"thread"`
	Schema json.RawMessage `json:"schema"`
}

// RunCodexProxy runs the real codex with args, as the adapter asked for
// codex, and returns its exit status. Neither variable reaches codex, or
// what it runs.
func RunCodexProxy(real string, args []string, schemaFile string) int {
	cmd := exec.Command(real, args...)
	cmd.Env = withoutEnv(os.Environ(), CodexProxyEnv, CodexOutputSchemaEnv)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if len(args) == 0 || args[0] != "app-server" {
		cmd.Stdin = os.Stdin
		return exitStatus(cmd.Run())
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return exitStatus(err)
	}
	if err := cmd.Start(); err != nil {
		return exitStatus(err)
	}

	// The adapter stops codex with a signal, which goes on to it.
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		for s := range signals {
			cmd.Process.Signal(s)
		}
	}()

	go func() {
		copyAddingOutputSchema(stdin, os.Stdin, schemaFile)
		stdin.Close()
	}()

	return exitStatus(cmd.Wait())
}

// copyAddingOutputSchema copies JSON-RPC messages, one to a line, from in to
// out, adding the schema in schemaFile to turn/start requests that need it.
func copyAddingOutputSchema(out io.Writer, in io.Reader, schemaFile string) error {
	reader := bufio.NewReaderSize(in, 64<<10)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			if bytes.Contains(line, []byte(`"turn/start"`)) {
				line = withOutputSchema(line, schemaFile)
			}
			if _, writeErr := out.Write(line); writeErr != nil {
				return writeErr
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
	}
}

// withOutputSchema returns a turn/start request with the schema in
// schemaFile as its outputSchema, when the file is there, it's for the
// request's thread, and the request has no schema of its own, such as the
// adapter's for writing a title. Anything else is returned as it was.
func withOutputSchema(line []byte, schemaFile string) []byte {
	if schemaFile == "" {
		return line
	}
	data, err := os.ReadFile(schemaFile)
	if err != nil {
		return line
	}
	var wanted codexOutputSchema
	if json.Unmarshal(data, &wanted) != nil || wanted.Thread == "" || len(wanted.Schema) == 0 {
		return line
	}

	var message map[string]json.RawMessage
	if json.Unmarshal(line, &message) != nil || string(message["method"]) != `"turn/start"` {
		return line
	}
	var params map[string]json.RawMessage
	if json.Unmarshal(message["params"], &params) != nil {
		return line
	}
	var thread string
	if json.Unmarshal(params["threadId"], &thread) != nil || thread != wanted.Thread {
		return line
	}
	if schema := bytes.TrimSpace(params["outputSchema"]); len(schema) > 0 && !bytes.Equal(schema, []byte("null")) {
		return line
	}

	params["outputSchema"] = wanted.Schema
	encodedParams, err := json.Marshal(params)
	if err != nil {
		return line
	}
	message["params"] = encodedParams
	encoded, err := json.Marshal(message)
	if err != nil {
		return line
	}

	return append(encoded, '\n')
}

// withoutEnv returns environ without the keys.
func withoutEnv(environ []string, keys ...string) []string {
	out := make([]string, 0, len(environ))
	for _, entry := range environ {
		key, _, _ := strings.Cut(entry, "=")
		if !slices.Contains(keys, key) {
			out = append(out, entry)
		}
	}

	return out
}

// exitStatus is the status to exit with after running a command.
func exitStatus(err error) int {
	if err == nil {
		return 0
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		if status, ok := exitErr.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return 128 + int(status.Signal())
		}
		return exitErr.ExitCode()
	}
	os.Stderr.WriteString("lewdev-sandbox: " + err.Error() + "\n")

	return 127
}
