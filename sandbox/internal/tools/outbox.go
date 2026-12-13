package tools

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// Entry is a tool call queued while lewdev wasn't connected, which the host
// takes from the outbox when it next is.
type Entry struct {
	ID     string          `json:"id"`
	Tool   string          `json:"tool"`
	Input  json.RawMessage `json:"input"`
	Caller json.RawMessage `json:"caller"`
	At     time.Time       `json:"at"`
}

// Outbox is the outbox file: one entry per line, removed once the host
// acknowledges it. Each change holds the file's lock, kept beside it, so
// the MCP servers queueing and the channel acknowledging don't trip on each
// other.
type Outbox string

// Append adds an entry.
func (o Outbox) Append(entry Entry) error {
	line, err := json.Marshal(entry)
	if err != nil {
		return err
	}

	return o.locked(func() error {
		file, err := os.OpenFile(string(o), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
		if err != nil {
			return err
		}
		if _, err := file.Write(append(line, '\n')); err != nil {
			file.Close()
			return err
		}

		return file.Close()
	})
}

// Read returns the entries, oldest first. Lines that aren't entries, as one
// cut short, are skipped.
func (o Outbox) Read() ([]Entry, error) {
	entries := []Entry{}
	err := o.locked(func() error {
		var err error
		entries, _, err = o.read()
		return err
	})

	return entries, err
}

// Ack removes the entries with the ids, rewriting the file whole so a crash
// never leaves half of it. Ids it doesn't have are ignored.
func (o Outbox) Ack(ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	remove := map[string]bool{}
	for _, id := range ids {
		remove[id] = true
	}

	return o.locked(func() error {
		_, lines, err := o.read()
		if err != nil {
			return err
		}
		var kept bytes.Buffer
		removed := false
		for _, line := range lines {
			var header struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(line, &header) == nil && remove[header.ID] {
				removed = true
				continue
			}
			kept.Write(line)
			kept.WriteByte('\n')
		}
		if !removed {
			return nil
		}

		tmp := string(o) + ".tmp"
		file, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
		if err != nil {
			return err
		}
		if _, err := file.Write(kept.Bytes()); err != nil {
			file.Close()
			return err
		}
		if err := file.Sync(); err != nil {
			file.Close()
			return err
		}
		if err := file.Close(); err != nil {
			return err
		}

		return os.Rename(tmp, string(o))
	})
}

// read reads the entries and every whole line, without the lock.
func (o Outbox) read() ([]Entry, [][]byte, error) {
	data, err := os.ReadFile(string(o))
	if errors.Is(err, fs.ErrNotExist) {
		return []Entry{}, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}

	entries := []Entry{}
	var lines [][]byte
	scanner := bufio.NewScanner(bytes.NewReader(data))
	scanner.Buffer(make([]byte, 0, 64<<10), 16<<20)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		line = bytes.Clone(line)
		lines = append(lines, line)
		var entry Entry
		if json.Unmarshal(line, &entry) == nil && entry.ID != "" {
			entries = append(entries, entry)
		}
	}

	return entries, lines, scanner.Err()
}

// locked runs fn holding the outbox's lock.
func (o Outbox) locked(fn func() error) error {
	if err := os.MkdirAll(filepath.Dir(string(o)), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(string(o)+".lock", os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)

	return fn()
}
