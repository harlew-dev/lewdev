package agentd

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTheCodexProxyAddsTheOutputSchemaToItsThreadsTurns(t *testing.T) {
	schemaFile := filepath.Join(t.TempDir(), "output-schema.json")
	os.WriteFile(schemaFile, mustMarshal(codexOutputSchema{Thread: "thr-main", Schema: json.RawMessage(`{"type":"object","properties":{}}`)}), 0o600)

	lines := []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"codex-acp"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"turn/start","params":{"threadId":"thr-main","input":[{"type":"text","text":"Count the fruit."}]}}`,
		// The adapter's own, for a title, on a thread of its own.
		`{"jsonrpc":"2.0","id":3,"method":"turn/start","params":{"threadId":"thr-title","input":[],"outputSchema":{"type":"object","title":"Title"}}}`,
		// One that already has a schema keeps it.
		`{"jsonrpc":"2.0","id":4,"method":"turn/start","params":{"threadId":"thr-main","input":[],"outputSchema":{"type":"object","title":"Own"}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"turn/start","params":{"threadId":"thr-other","input":[]}}`,
		`{"jsonrpc":"2.0","method":"note","params":{"text":"turn/start"}}`,
		`not json, "turn/start"`,
	}
	var out bytes.Buffer
	if err := copyAddingOutputSchema(&out, strings.NewReader(strings.Join(lines, "\n")+"\n"), schemaFile); err != nil {
		t.Fatal(err)
	}

	got := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
	if len(got) != len(lines) {
		t.Fatalf("lines = %q", got)
	}
	var started struct {
		Params struct {
			ThreadID     string          `json:"threadId"`
			Input        json.RawMessage `json:"input"`
			OutputSchema json.RawMessage `json:"outputSchema"`
		} `json:"params"`
	}
	if err := json.Unmarshal([]byte(got[1]), &started); err != nil {
		t.Fatal(err)
	}
	if string(started.Params.OutputSchema) != `{"type":"object","properties":{}}` || started.Params.ThreadID != "thr-main" || !strings.Contains(string(started.Params.Input), "Count the fruit.") {
		t.Errorf("the thread's turn/start = %s", got[1])
	}
	for _, i := range []int{0, 2, 3, 4, 5, 6} {
		if got[i] != lines[i] {
			t.Errorf("line %d = %s, want it as it was", i, got[i])
		}
	}
}

func TestTheCodexProxyPassesTurnsOnWithoutASchemaFile(t *testing.T) {
	line := `{"jsonrpc":"2.0","id":2,"method":"turn/start","params":{"threadId":"thr-main","input":[]}}` + "\n"

	for _, schemaFile := range []string{"", filepath.Join(t.TempDir(), "missing.json")} {
		var out bytes.Buffer
		if err := copyAddingOutputSchema(&out, strings.NewReader(line), schemaFile); err != nil {
			t.Fatal(err)
		}
		if out.String() != line {
			t.Errorf("with %q, out = %s", schemaFile, out.String())
		}
	}
}

func TestTheCodexProxyCopiesALastLineWithoutANewline(t *testing.T) {
	var out bytes.Buffer
	if err := copyAddingOutputSchema(&out, strings.NewReader(`{"id":1}`), ""); err != nil {
		t.Fatal(err)
	}
	if out.String() != `{"id":1}` {
		t.Errorf("out = %q", out.String())
	}
}
