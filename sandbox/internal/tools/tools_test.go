package tools

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWithoutAToolsFileThereAreNoTools(t *testing.T) {
	list, err := Load(filepath.Join(t.TempDir(), "tools.json"))
	if err != nil || list == nil || len(list) != 0 {
		t.Errorf("Load = %v, %v", list, err)
	}
}

func TestTheOutboxKeepsWhatsNotAcknowledged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "outbox.jsonl")
	box := Outbox(path)
	for _, id := range []string{"A", "B", "C"} {
		if err := box.Append(Entry{ID: id, Tool: "task_create", Input: json.RawMessage(`{}`), Caller: json.RawMessage(`{}`), At: time.Now()}); err != nil {
			t.Fatal(err)
		}
	}
	// A line cut short is skipped, and kept for whoever reads it.
	file, _ := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	file.WriteString(`{"id":"D","to`)
	file.Close()

	if err := box.Ack([]string{"B", "unknown"}); err != nil {
		t.Fatal(err)
	}
	entries, err := box.Read()
	if err != nil || len(entries) != 2 || entries[0].ID != "A" || entries[1].ID != "C" {
		t.Errorf("entries = %+v, %v", entries, err)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v", info.Mode())
	}
}

func TestACacheFileMustBeInTheCache(t *testing.T) {
	for _, file := range []string{"", "../secrets", "/etc/passwd", "a/../../b"} {
		if _, err := cachePath("/root/.lewdev/cache", file); err == nil {
			t.Errorf("%q was taken", file)
		}
	}
	if path, err := cachePath("/root/.lewdev/cache", "tasks/assigned.json"); err != nil || path != "/root/.lewdev/cache/tasks/assigned.json" {
		t.Errorf("path = %s, %v", path, err)
	}
}
