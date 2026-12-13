package agentd

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// fruitSchema and colourSchema are output schemas, each with a title the
// fake agent answers with.
var (
	fruitSchema  = json.RawMessage(`{"type": "object", "title": "Fruit", "properties": {"total": {"type": "integer"}}}`)
	colourSchema = json.RawMessage(`{"type": "object", "title": "Colour", "properties": {}}`)
)

func withSchema(schema json.RawMessage) func(*Request) {
	return func(r *Request) { r.OutputSchema = schema }
}

func outputOf(t *testing.T, event map[string]any) map[string]any {
	t.Helper()

	output, ok := event["output"].(map[string]any)
	if !ok {
		t.Fatalf("finished has no output: %v", event)
	}

	return output
}

func TestClaudeAnswersInTheTurnsOutputSchema(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "answer", withSchema(fruitSchema))
	events := f.waitFor(t, "cnv_1", finished(1))

	if output := outputOf(t, events[len(events)-1]); !reflect.DeepEqual(output, map[string]any{"title": "Fruit"}) {
		t.Errorf("output = %v", output)
	}
	if started := events[0]; started["type"] != EventStarted || started["output_schema"].(map[string]any)["title"] != "Fruit" {
		t.Errorf("started = %v", started)
	}
	// The agent works as it always does, and says so.
	if got := types(events); !strings.Contains(strings.Join(got, ","), "text,tool_call") {
		t.Errorf("types = %v", got)
	}

	sessions := f.fakeRequests(t, "session/new")
	if len(sessions) != 1 {
		t.Fatalf("session/new = %v", sessions)
	}
	claude := sessions[0]["_meta"].(map[string]any)["claudeCode"].(map[string]any)
	format := claude["options"].(map[string]any)["outputFormat"].(map[string]any)
	if format["type"] != "json_schema" || format["schema"].(map[string]any)["title"] != "Fruit" {
		t.Errorf("outputFormat = %v", format)
	}
	asked, _ := json.Marshal(claude["emitRawSDKMessages"])
	if !strings.Contains(string(asked), `{"type":"result"}`) {
		t.Errorf("emitRawSDKMessages = %s", asked)
	}
}

func TestClaudesSessionIsOpenedAgainOnlyWhenTheSchemaChanges(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "answer", withSchema(fruitSchema))
	f.waitFor(t, "cnv_1", finished(1))
	f.prompt(t, AgentClaudeCode, "cnv_1", "answer", func(r *Request) {
		r.Message = "msg_again"
		r.OutputSchema = fruitSchema
	})
	f.waitFor(t, "cnv_1", finished(2))
	f.prompt(t, AgentClaudeCode, "cnv_1", "answer", func(r *Request) {
		r.Message = "msg_colour"
		r.OutputSchema = colourSchema
	})
	colour := f.waitFor(t, "cnv_1", finished(3))
	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", nil)
	plain := f.waitFor(t, "cnv_1", finished(4))

	if output := outputOf(t, colour[len(colour)-1]); output["title"] != "Colour" {
		t.Errorf("the third turn's output = %v", output)
	}
	if _, ok := plain[len(plain)-1]["output"]; ok {
		t.Errorf("a turn without a schema has output: %v", plain[len(plain)-1])
	}

	resumes := f.fakeRequests(t, "session/resume")
	if len(resumes) != 2 {
		t.Fatalf("session/resume = %v", resumes)
	}
	colourFormat := resumes[0]["_meta"].(map[string]any)["claudeCode"].(map[string]any)["options"].(map[string]any)["outputFormat"].(map[string]any)
	if colourFormat["schema"].(map[string]any)["title"] != "Colour" || resumes[0]["sessionId"] != "ses-fake" {
		t.Errorf("the first resume = %v", resumes[0])
	}
	if _, ok := resumes[1]["_meta"].(map[string]any)["claudeCode"].(map[string]any)["options"]; ok {
		t.Errorf("the session was opened again for a turn without a schema with one: %v", resumes[1])
	}
}

func TestCodexAnswersInTheTurnsOutputSchemaWithItsLastMessage(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentCodex, "cnv_1", "answer", withSchema(fruitSchema))
	events := f.waitFor(t, "cnv_1", finished(1))

	if output := outputOf(t, events[len(events)-1]); !reflect.DeepEqual(output, map[string]any{"thread": "ses-fake", "title": "Fruit"}) {
		t.Errorf("output = %v", output)
	}
	if _, err := os.Stat(filepath.Join(f.config.Dir, "cnv_1", "output-schema.json")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the turn's schema was left behind: %v", err)
	}

	env := f.fakeRequests(t, "env")
	if len(env) != 1 {
		t.Fatalf("the adapter's env = %v", env)
	}
	if self, _ := os.Executable(); env[0]["codex_path"] != self || env[0]["codex"] != "/usr/local/bin/codex" {
		t.Errorf("the adapter's codex = %v, at CODEX_PATH %v", env[0]["codex"], env[0]["codex_path"])
	}

	// The next turn, without a schema, isn't given one.
	f.prompt(t, AgentCodex, "cnv_1", "hello", nil)
	plain := f.waitFor(t, "cnv_1", finished(2))
	if _, ok := plain[len(plain)-1]["output"]; ok {
		t.Errorf("a turn without a schema has output: %v", plain[len(plain)-1])
	}
}

func TestATurnThatDoesntAnswerInItsSchemaSaysSo(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "hello", withSchema(fruitSchema))
	f.prompt(t, AgentCodex, "cnv_2", "hello", withSchema(fruitSchema))

	for conversation, says := range map[string]string{"cnv_1": "without answering in the output schema", "cnv_2": "isn't JSON in the output schema: Hello"} {
		events := f.waitFor(t, conversation, finished(1))
		end, failure := events[len(events)-1], events[len(events)-2]
		if output, ok := end["output"]; !ok || output != nil {
			t.Errorf("%s: finished = %v", conversation, end)
		}
		if failure["type"] != EventError || !strings.Contains(failure["text"].(string), says) {
			t.Errorf("%s: the event before finished = %v", conversation, failure)
		}
	}
}

func TestAPromptWithAnOutputSchemaRunsAsATurnOfItsOwn(t *testing.T) {
	f := newFixture(t, nil)

	f.prompt(t, AgentClaudeCode, "cnv_1", "slow", nil)
	f.waitFor(t, "cnv_1", ofType(EventText))

	refused := f.prompt(t, AgentClaudeCode, "cnv_1", "answer", func(r *Request) {
		r.Steer = true
		r.OutputSchema = fruitSchema
	})
	if refused.Error == nil || refused.Error.Code != CodeNotSteerable {
		t.Fatalf("steering a prompt with a schema = %+v", refused)
	}

	queued := f.prompt(t, AgentClaudeCode, "cnv_1", "answer", func(r *Request) {
		r.Steer, r.Queue = true, true
		r.OutputSchema = fruitSchema
	})
	if !queued.Queued {
		t.Fatalf("steering a prompt with a schema, or queueing it = %+v", queued)
	}

	f.call(t, Request{Command: CommandCancel, Conversation: "cnv_1"})
	events := f.waitFor(t, "cnv_1", finished(2))
	if output := outputOf(t, events[len(events)-1]); output["title"] != "Fruit" {
		t.Errorf("the queued prompt's output = %v", output)
	}
}

func TestAnOutputSchemaMustBeAnObjectSchema(t *testing.T) {
	f := newFixture(t, nil)

	for _, schema := range []string{`[1]`, `"object"`, `{"type": "string"}`, `{"properties": {}}`} {
		response := f.prompt(t, AgentClaudeCode, "cnv_1", "answer", withSchema(json.RawMessage(schema)))
		if response.Error == nil || response.Error.Code != CodeInvalidRequest {
			t.Errorf("output_schema %s = %+v", schema, response)
		}
	}
}

func TestWithCodexProxy(t *testing.T) {
	env, proxied := withCodexProxy([]string{"PATH=/usr/bin", "CODEX_PATH=/usr/local/bin/codex"}, "/usr/local/bin/lewdev-sandbox", "/root/.lewdev/agents/cnv_1/output-schema.json")
	want := []string{"PATH=/usr/bin", "CODEX_PATH=/usr/local/bin/lewdev-sandbox", CodexProxyEnv + "=/usr/local/bin/codex", CodexOutputSchemaEnv + "=/root/.lewdev/agents/cnv_1/output-schema.json"}
	if !proxied || !reflect.DeepEqual(env, want) {
		t.Errorf("env = %v, %v", env, proxied)
	}

	// Without a codex of its own, the adapter runs its bundled one.
	if env, proxied := withCodexProxy([]string{"PATH=/usr/bin"}, "/usr/local/bin/lewdev-sandbox", "schema.json"); proxied || !reflect.DeepEqual(env, []string{"PATH=/usr/bin"}) {
		t.Errorf("without CODEX_PATH, env = %v, %v", env, proxied)
	}
}
