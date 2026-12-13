package agentd

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// sdkMessageMethod is the notification Claude's adapter sends each of
// Claude's own messages in, when the session asks for them; the daemon asks
// for the ones about background tasks (see agentSpec.sessionMeta).
const sdkMessageMethod = "_claude/sdkMessage"

// Task states. A task is listed while it's running or paused, and reported
// once more when it ends.
const (
	TaskRunning   = "running"
	TaskPaused    = "paused"
	TaskCompleted = "completed"
	TaskFailed    = "failed"
	TaskStopped   = "stopped"
)

// stoppableTaskTypes are the tasks the daemon can stop: Claude's background
// commands and monitors, which run as processes writing to their output
// file. Subagents and workflows run inside Claude.
var stoppableTaskTypes = []string{"local_bash", "local_monitor"}

// taskStopGrace is how long a stopped task's processes have to exit on
// SIGTERM before they're killed.
var taskStopGrace = 3 * time.Second

// procDir is where processes are read from.
var procDir = "/proc"

// Task is work the agent left running in the background, which it reports
// on in a turn of its own when it ends: a command, a monitor, a subagent or
// a workflow, as Claude's own messages describe it.
type Task struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Description string `json:"description"`
	// CallID is the tool call that started it.
	CallID string `json:"call_id,omitempty"`
	Status string `json:"status"`
	// Summary is the agent's line on how it's going, or how it ended.
	Summary    string `json:"summary,omitempty"`
	OutputFile string `json:"output_file,omitempty"`
	// Ambient is housekeeping, such as a watcher, rather than work the
	// agent waits on; it doesn't keep the sandbox awake.
	Ambient   bool       `json:"ambient,omitempty"`
	Stoppable bool       `json:"stoppable"`
	StartedAt time.Time  `json:"started_at"`
	EndedAt   *time.Time `json:"ended_at,omitempty"`

	// background is whether it runs in the background yet: a command the
	// agent waits on is a task too, until it's moved there.
	background bool
	// stopping is set once the daemon has stopped it, so it ends stopped
	// however Claude reports its processes' end.
	stopping bool
	// order is when the daemon first heard of it, among the conversation's
	// tasks.
	order int
	// ending is how Claude said it ended, ahead of its notification.
	ending string
}

func (t *Task) ended() bool {
	return t.Status == TaskCompleted || t.Status == TaskFailed || t.Status == TaskStopped
}

// fields are the task event's: the task, whole.
func (t *Task) fields() map[string]any {
	var task map[string]any
	json.Unmarshal(mustMarshal(t), &task)

	return map[string]any{"task": task}
}

// sdkTaskMessage is what's read of Claude's messages about tasks.
type sdkTaskMessage struct {
	Type           string `json:"type"`
	Subtype        string `json:"subtype"`
	TaskID         string `json:"task_id"`
	ToolUseID      string `json:"tool_use_id"`
	TaskType       string `json:"task_type"`
	Description    string `json:"description"`
	IsBackgrounded *bool  `json:"is_backgrounded"`
	Ambient        bool   `json:"ambient"`
	Status         string `json:"status"`
	Summary        string `json:"summary"`
	OutputFile     string `json:"output_file"`
	Patch          struct {
		Status         string `json:"status"`
		Description    string `json:"description"`
		Error          string `json:"error"`
		IsBackgrounded *bool  `json:"is_backgrounded"`
	} `json:"patch"`
	Tasks []struct {
		TaskID      string `json:"task_id"`
		TaskType    string `json:"task_type"`
		Description string `json:"description"`
		Ambient     bool   `json:"ambient"`
	} `json:"tasks"`
}

// resultLocked takes Claude's result for a prompted turn: its structured
// output, when the turn has an output schema, for the turn's finished event
// to carry. Without one, it notes why, as when Claude couldn't match the
// schema in the tries it has. A result for a turn Claude started itself, as
// after a background task, isn't the prompt's answer.
func (c *conversation) resultLocked(params json.RawMessage) {
	t := c.turn
	if t == nil || len(t.outputSchema) == 0 {
		return
	}
	var notification struct {
		Message struct {
			Subtype          string          `json:"subtype"`
			Errors           []string        `json:"errors"`
			StructuredOutput json.RawMessage `json:"structured_output"`
			Origin           struct {
				Kind string `json:"kind"`
			} `json:"origin"`
		} `json:"message"`
	}
	if json.Unmarshal(params, &notification) != nil {
		return
	}
	m := notification.Message
	if m.Origin.Kind != "" && m.Origin.Kind != "human" {
		return
	}

	if output := bytes.TrimSpace(m.StructuredOutput); len(output) > 0 && !bytes.Equal(output, []byte("null")) {
		t.output = slices.Clone(output)
		t.outputFailed = ""
		return
	}
	if m.Subtype == "error_max_structured_output_retries" {
		t.outputFailed = "The agent couldn't answer in the output schema in the tries it has."
		if len(m.Errors) > 0 {
			t.outputFailed += " " + strings.Join(m.Errors, " ")
		}
	}
}

// handleSDKMessageLocked takes one of Claude's own messages: its tasks'
// lifecycles, and the whole set of what it runs in the background, which
// replaces what the daemon had whenever it changes.
func (c *conversation) handleSDKMessageLocked(a *adapter, params json.RawMessage) {
	var notification struct {
		Message sdkTaskMessage `json:"message"`
	}
	if json.Unmarshal(params, &notification) != nil {
		return
	}
	if notification.Message.Type == "result" {
		c.resultLocked(params)
		return
	}
	if notification.Message.Type != "system" {
		return
	}
	m := notification.Message
	a.reportsTasks = true
	c.lastActivity = c.daemon.now()

	if m.Subtype == "background_tasks_changed" {
		live := map[string]bool{}
		for _, entry := range m.Tasks {
			live[entry.TaskID] = true
			t := c.taskLocked(entry.TaskID)
			if t == nil {
				continue
			}
			changed := !t.background || t.Ambient != entry.Ambient
			t.background = true
			t.Ambient = entry.Ambient
			changed = setString(&t.Type, entry.TaskType) || changed
			changed = setString(&t.Description, entry.Description) || changed
			if changed {
				c.taskChangedLocked(t)
			}
		}
		// A task that left the set without its notification, as when a
		// message was missed, ends as it last was, or stopped.
		for _, id := range sortedKeys(c.tasks) {
			if t := c.tasks[id]; t.background && !live[id] {
				c.endTaskLocked(t, "", "")
			}
		}
		c.scheduleIdleLocked()
		return
	}

	t := c.taskLocked(m.TaskID)
	if t == nil {
		return
	}
	changed := setString(&t.CallID, m.ToolUseID)
	changed = setString(&t.Type, m.TaskType) || changed
	changed = setString(&t.Description, m.Description) || changed
	if call := c.calls[t.CallID]; call != nil {
		changed = setString(&t.OutputFile, taskOutputPath(call)) || changed
	}

	switch m.Subtype {
	case "task_started":
		background := m.TaskType != "local_bash" && m.TaskType != "local_agent"
		if m.IsBackgrounded != nil {
			background = *m.IsBackgrounded
		}
		if background && !t.background {
			t.background = true
			changed = true
		}
		if m.Ambient != t.Ambient {
			t.Ambient = m.Ambient
			changed = true
		}

	case "task_updated":
		changed = setString(&t.Description, m.Patch.Description) || changed
		if m.Patch.IsBackgrounded != nil && *m.Patch.IsBackgrounded && !t.background {
			t.background = true
			changed = true
		}
		if state := taskState(m.Patch.Status); state != "" {
			// An end waits for the notification that follows, with its
			// summary; a task the agent waited on has none.
			if state == TaskCompleted || state == TaskFailed || state == TaskStopped {
				t.ending = state
				setString(&t.Summary, m.Patch.Error)
				if !t.background {
					c.endTaskLocked(t, state, "")
				}
				return
			}
			changed = setString(&t.Status, state) || changed
		}

	case "task_progress":
		changed = setString(&t.Summary, m.Summary) || changed

	case "task_notification":
		setString(&t.OutputFile, m.OutputFile)
		c.endTaskLocked(t, taskState(m.Status), m.Summary)
		return

	default:
		return
	}

	if changed {
		c.taskChangedLocked(t)
	}
}

// toolCallChangedLocked takes where a background command writes its output
// from the result of the tool call that started it, which says so, as
// Claude only names the file once the command has ended.
func (c *conversation) toolCallChangedLocked(call map[string]any) {
	id, _ := call["call_id"].(string)
	path := ""
	for _, t := range c.tasks {
		if t.CallID != id || id == "" {
			continue
		}
		if path == "" {
			path = taskOutputPath(call)
		}
		if setString(&t.OutputFile, path) {
			c.taskChangedLocked(t)
		}
	}
}

// outputPathPattern finds where Claude Code says a background command's
// output goes, in the result of the tool call that started it.
var outputPathPattern = regexp.MustCompile(`Output is being written to: (/\S+?\.output)`)

// taskOutputPath is where a tool call's result says its command's output
// goes, or empty.
func taskOutputPath(call map[string]any) string {
	result := string(mustMarshal([]any{call["output"], call["content"]}))
	if match := outputPathPattern.FindStringSubmatch(result); match != nil {
		return match[1]
	}

	return ""
}

// taskLocked returns the task, recording it the first time it's named; nil
// for one that has ended, whose late messages are dropped.
func (c *conversation) taskLocked(id string) *Task {
	if id == "" || c.endedTasks[id] {
		return nil
	}
	if t := c.tasks[id]; t != nil {
		return t
	}

	c.taskOrder++
	t := &Task{ID: id, Status: TaskRunning, StartedAt: c.daemon.now().UTC().Truncate(time.Millisecond), order: c.taskOrder}
	c.tasks[id] = t

	return t
}

// taskChangedLocked reports a task running in the background as it
// changes.
func (c *conversation) taskChangedLocked(t *Task) {
	t.Stoppable = slices.Contains(stoppableTaskTypes, t.Type) && !t.stopping
	if t.background {
		c.emitLocked(EventTask, t.fields())
	}
}

// endTaskLocked reports how a task ended and forgets it. Without a state,
// it ended as Claude last said, or else stopped.
func (c *conversation) endTaskLocked(t *Task, state, summary string) {
	switch {
	case t.stopping:
		state = TaskStopped
	case state == "":
		state = valueOr(t.ending, TaskStopped)
	}
	t.Status = state
	setString(&t.Summary, summary)
	ended := c.daemon.now().UTC().Truncate(time.Millisecond)
	t.EndedAt = &ended
	t.Stoppable = false
	if t.background {
		c.emitLocked(EventTask, t.fields())
	}
	delete(c.tasks, t.ID)
	c.endedTasks[t.ID] = true
	c.scheduleIdleLocked()
}

// backgroundTasksLocked lists the tasks running in the background, oldest
// first.
func (c *conversation) backgroundTasksLocked() []Task {
	var tasks []Task
	for _, t := range c.tasks {
		if t.background && !t.ended() {
			tasks = append(tasks, *t)
		}
	}
	slices.SortFunc(tasks, func(a, b Task) int { return a.order - b.order })

	return tasks
}

// hasBackgroundWorkLocked says whether the agent has work in the background
// it will report on, which keeps its adapter running: the tasks Claude
// reports, or, for an adapter that reports none, the tool calls started with
// run_in_background that no turn of its own has reported on yet.
func (c *conversation) hasBackgroundWorkLocked() bool {
	if c.adapter == nil {
		return false
	}
	if !c.adapter.reportsTasks {
		return len(c.background) > 0
	}
	for _, t := range c.tasks {
		if t.background && !t.ended() && !t.Ambient {
			return true
		}
	}

	return false
}

// stopTask stops a task running in the background: its processes get
// SIGTERM, then SIGKILL after taskStopGrace. The task ends stopped, and the
// agent reports on it in a turn of its own, as for any task that ends.
func (c *conversation) stopTask(id string) error {
	c.mu.Lock()
	t := c.tasks[id]
	if t == nil || !t.background || c.adapter == nil {
		c.mu.Unlock()
		return &Error{Code: CodeUnknownTask, Message: fmt.Sprintf("There's no task %q running in this conversation.", id)}
	}
	if !t.Stoppable {
		c.mu.Unlock()
		return &Error{Code: CodeTaskNotStoppable, Message: fmt.Sprintf("The task %q is the agent's own work, not a command, so it can't be stopped from here. Ask the agent to stop it.", id)}
	}
	root := c.adapter.cmd.Process.Pid
	c.mu.Unlock()

	pids := taskProcesses(procDir, root, id)
	if len(pids) == 0 {
		return &Error{Code: CodeUnknownTask, Message: fmt.Sprintf("The task %q has no processes left: it's ending.", id)}
	}
	groups := signalTask(pids, root, syscall.SIGTERM)

	c.mu.Lock()
	if t := c.tasks[id]; t != nil {
		t.stopping = true
		t.Stoppable = false
		c.taskChangedLocked(t)
	}
	c.mu.Unlock()

	go func() {
		time.Sleep(taskStopGrace)
		for _, pgid := range groups {
			syscall.Kill(-pgid, syscall.SIGKILL)
		}
		for _, pid := range pids {
			syscall.Kill(pid, syscall.SIGKILL)
		}
	}()

	return nil
}

// taskProcesses finds a task's processes among the adapter's descendants:
// those writing to its output file, which Claude Code points a background
// command's stdout and stderr at (<tasks dir>/<id>.output), and what they
// started.
func taskProcesses(procDir string, root int, id string) []int {
	entries, err := os.ReadDir(procDir)
	if err != nil {
		return nil
	}

	parents := map[int]int{}
	for _, entry := range entries {
		pid, err := strconv.Atoi(entry.Name())
		if err != nil {
			continue
		}
		if ppid, ok := parentPID(procDir, pid); ok {
			parents[pid] = ppid
		}
	}
	descends := func(pid, from int) bool {
		for seen := 0; pid > 1 && seen < len(parents); seen++ {
			if pid == from {
				return true
			}
			pid = parents[pid]
		}
		return pid == from
	}

	suffix := string(filepath.Separator) + filepath.Join("tasks", id+".output")
	var writers []int
	for pid := range parents {
		if pid == root || !descends(pid, root) {
			continue
		}
		for _, fd := range []string{"1", "2"} {
			target, err := os.Readlink(filepath.Join(procDir, strconv.Itoa(pid), "fd", fd))
			if err == nil && strings.HasSuffix(target, suffix) {
				writers = append(writers, pid)
				break
			}
		}
	}

	var pids []int
	for pid := range parents {
		for _, writer := range writers {
			if descends(pid, writer) {
				pids = append(pids, pid)
				break
			}
		}
	}
	slices.Sort(pids)

	return pids
}

// parentPID reads a process's parent from /proc/<pid>/stat, whose command
// name, in parentheses, may itself hold spaces and parentheses.
func parentPID(procDir string, pid int) (int, bool) {
	data, err := os.ReadFile(filepath.Join(procDir, strconv.Itoa(pid), "stat"))
	if err != nil {
		return 0, false
	}
	end := strings.LastIndexByte(string(data), ')')
	if end < 0 {
		return 0, false
	}
	fields := strings.Fields(string(data[end+1:]))
	if len(fields) < 2 {
		return 0, false
	}
	ppid, err := strconv.Atoi(fields[1])

	return ppid, err == nil
}

// signalTask signals each of a task's processes and its process group,
// unless the group is the adapter's own, and returns the groups signalled.
func signalTask(pids []int, root int, signal syscall.Signal) []int {
	rootGroup, _ := syscall.Getpgid(root)
	groups := map[int]bool{}
	for _, pid := range pids {
		if pgid, err := syscall.Getpgid(pid); err == nil && pgid != rootGroup && pgid > 1 && !groups[pgid] {
			groups[pgid] = true
			syscall.Kill(-pgid, signal)
		}
		syscall.Kill(pid, signal)
	}

	return slices.Sorted(maps.Keys(groups))
}

// taskState is lewdev's word for a task's status as Claude gives it, or
// empty for one it doesn't know.
func taskState(status string) string {
	switch status {
	case "pending", "running":
		return TaskRunning
	case "paused":
		return TaskPaused
	case "completed":
		return TaskCompleted
	case "failed":
		return TaskFailed
	case "killed", "cancelled", "stopped":
		return TaskStopped
	}

	return ""
}

// setString sets target to value when value isn't empty, saying whether it
// changed.
func setString(target *string, value string) bool {
	if value == "" || *target == value {
		return false
	}
	*target = value

	return true
}
