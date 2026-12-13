package agentd

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// worktreeFixture is a daemon whose worktrees go in a workspace of its own,
// beside a repository with one commit on main: api, with a folder web, and
// an untracked .env and config folder of the kind a worktree copies.
type worktreeFixture struct {
	*fixture
	workspace string
	repo      string
}

func newWorktreeFixture(t *testing.T) *worktreeFixture {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git isn't installed")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_AUTHOR_NAME", "lewdev")
	t.Setenv("GIT_AUTHOR_EMAIL", "agent@lewdev.test")
	t.Setenv("GIT_COMMITTER_NAME", "lewdev")
	t.Setenv("GIT_COMMITTER_EMAIL", "agent@lewdev.test")

	workspace := t.TempDir()
	f := &worktreeFixture{workspace: workspace, repo: filepath.Join(workspace, "api")}
	f.fixture = newFixture(t, func(c *Config) { c.WorktreesDir = filepath.Join(workspace, ".worktrees") })

	writeFile(t, filepath.Join(f.repo, "web", "index.html"), "<h1>hi</h1>", 0o644)
	writeFile(t, filepath.Join(f.repo, ".gitignore"), ".env\nconfig/local/\n", 0o644)
	runGit(t, f.repo, "init", "-q", "-b", "main")
	runGit(t, f.repo, "add", ".")
	runGit(t, f.repo, "commit", "-q", "-m", "First")
	writeFile(t, filepath.Join(f.repo, ".env"), "SECRET=1", 0o600)
	writeFile(t, filepath.Join(f.repo, "config", "local", "settings.json"), "{}", 0o640)

	return f
}

func (f *worktreeFixture) promptWithWorktree(t *testing.T, conversation, directory string, worktree WorktreeRequest) Response {
	t.Helper()

	return f.prompt(t, AgentClaudeCode, conversation, "hello", func(r *Request) {
		r.Directory = directory
		r.Worktree = &worktree
	})
}

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()

	out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("git %s: %v: %s", strings.Join(args, " "), err, out)
	}

	return strings.TrimSpace(string(out))
}

func writeFile(t *testing.T, path, content string, mode os.FileMode) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
}

func TestAConversationWorksInAWorktreeOfItsOwn(t *testing.T) {
	f := newWorktreeFixture(t)

	response := f.promptWithWorktree(t, "cnv_1", filepath.Join(f.repo, "web"), WorktreeRequest{Copy: []string{".env", "config/local", "missing"}})
	if !response.OK {
		t.Fatalf("prompt = %+v", response.Error)
	}

	path := filepath.Join(f.workspace, ".worktrees", "api", "cnv_1")
	want := Worktree{Path: path, Branch: "lewdev/cnv_1", From: "main", Repository: f.repo, Directory: filepath.Join(path, "web")}
	if response.Worktree == nil || *response.Worktree != want {
		t.Fatalf("worktree = %+v, want %+v", response.Worktree, want)
	}
	if response.Conversation.Directory != want.Directory || response.Conversation.Worktree == nil {
		t.Errorf("status = %+v", response.Conversation)
	}

	// The agent works in the worktree's own web folder.
	f.waitFor(t, "cnv_1", finished(1))
	if sessions := f.fakeRequests(t, "session/new"); len(sessions) != 1 || sessions[0]["cwd"] != want.Directory {
		t.Errorf("sessions = %v", sessions)
	}
	if branch := runGit(t, path, "rev-parse", "--abbrev-ref", "HEAD"); branch != "lewdev/cnv_1" {
		t.Errorf("the worktree's branch = %s", branch)
	}

	// The untracked files are copied with their modes; a missing one is
	// skipped.
	for file, mode := range map[string]os.FileMode{".env": 0o600, "config/local/settings.json": 0o640} {
		info, err := os.Stat(filepath.Join(path, file))
		if err != nil || info.Mode().Perm() != mode {
			t.Errorf("%s = %v, %v; want mode %v", file, info, err, mode)
		}
	}

	// The worktree outlives a restart.
	f.config.Socket = filepath.Join(filepath.Dir(f.config.Socket), "agentd2.sock")
	f.config.Lock = f.config.Socket + ".lock"
	f.start(t)
	status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}).Conversation
	if status == nil || status.Directory != want.Directory || status.Worktree == nil || *status.Worktree != want {
		t.Errorf("status after a restart = %+v", status)
	}
}

func TestAWorktreeBranchesFromWhatItsAskedTo(t *testing.T) {
	f := newWorktreeFixture(t)
	first := runGit(t, f.repo, "rev-parse", "HEAD")
	writeFile(t, filepath.Join(f.repo, "README"), "more", 0o644)
	runGit(t, f.repo, "add", "README")
	runGit(t, f.repo, "commit", "-q", "-m", "Second")

	response := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{Branch: "fix/login", From: first})
	if !response.OK || response.Worktree.Branch != "fix/login" || response.Worktree.From != first || response.Worktree.Directory != response.Worktree.Path {
		t.Fatalf("prompt = %+v, %+v", response.Error, response.Worktree)
	}
	if head := runGit(t, response.Worktree.Path, "rev-parse", "HEAD"); head != first {
		t.Errorf("the worktree is at %s, want %s", head, first)
	}

	// Without a branch checked out, a worktree is from the commit.
	runGit(t, f.repo, "checkout", "-q", "--detach")
	detached := runGit(t, f.repo, "rev-parse", "HEAD")
	response = f.promptWithWorktree(t, "cnv_2", f.repo, WorktreeRequest{})
	if !response.OK || response.Worktree.From != detached {
		t.Errorf("detached = %+v, %+v", response.Error, response.Worktree)
	}
}

func TestAFirstPromptSentAgainKeepsItsWorktree(t *testing.T) {
	f := newWorktreeFixture(t)

	first := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{Branch: "mine"})
	if !first.OK {
		t.Fatalf("prompt = %+v", first.Error)
	}
	f.waitFor(t, "cnv_1", finished(1))

	// As when lewdev-sandbox lost the conversation after making its
	// worktree.
	if response := f.call(t, Request{Command: CommandDelete, Conversation: "cnv_1"}); !response.OK {
		t.Fatalf("delete = %+v", response)
	}
	again := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{Branch: "mine"})
	if !again.OK || *again.Worktree != *first.Worktree {
		t.Errorf("again = %+v, %+v; want %+v", again.Error, again.Worktree, first.Worktree)
	}
}

func TestANamedWorktreeIsInAFolderOfThatName(t *testing.T) {
	f := newWorktreeFixture(t)

	response := f.promptWithWorktree(t, "cnv_1", filepath.Join(f.repo, "web"), WorktreeRequest{Branch: "fix/login", Name: "login-fix"})
	want := filepath.Join(f.workspace, ".worktrees", "api", "login-fix")
	if !response.OK || response.Worktree.Path != want || response.Worktree.Directory != filepath.Join(want, "web") {
		t.Fatalf("prompt = %+v, %+v", response.Error, response.Worktree)
	}
	f.waitFor(t, "cnv_1", finished(1))

	// The same first prompt sent again takes it; another chat's can't.
	if response := f.call(t, Request{Command: CommandDelete, Conversation: "cnv_1"}); !response.OK {
		t.Fatalf("delete = %+v", response)
	}
	if again := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{Branch: "fix/login", Name: "login-fix"}); !again.OK || again.Worktree.Path != want {
		t.Errorf("again = %+v, %+v", again.Error, again.Worktree)
	}
	other := f.promptWithWorktree(t, "cnv_2", f.repo, WorktreeRequest{Branch: "fix/other", Name: "login-fix"})
	if other.Error == nil || other.Error.Code != CodeWorktreeFailed || !strings.Contains(other.Error.Message, "named login-fix already") {
		t.Errorf("another with the name = %+v", other.Error)
	}
	if out, err := exec.Command("git", "-C", f.repo, "rev-parse", "--verify", "-q", "refs/heads/fix/other").CombinedOutput(); err == nil {
		t.Errorf("fix/other was made: %s", out)
	}
}

func TestAWorktreeOfAWorktreeIsInItsRepositorysFolder(t *testing.T) {
	f := newWorktreeFixture(t)

	first := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{})
	if !first.OK {
		t.Fatalf("prompt = %+v", first.Error)
	}
	second := f.promptWithWorktree(t, "cnv_2", filepath.Join(first.Worktree.Path, "web"), WorktreeRequest{})
	want := filepath.Join(f.workspace, ".worktrees", "api", "cnv_2")
	if !second.OK || second.Worktree.Path != want || second.Worktree.Directory != filepath.Join(want, "web") {
		t.Errorf("second = %+v, %+v; want it in %s", second.Error, second.Worktree, want)
	}
}

func TestAWorktreeThatCantBeMadeRefusesThePrompt(t *testing.T) {
	f := newWorktreeFixture(t)
	runGit(t, f.repo, "branch", "taken")
	outside := t.TempDir()

	for name, test := range map[string]struct {
		directory string
		worktree  WorktreeRequest
		code      string
		message   string
	}{
		"not in a repository":  {outside, WorktreeRequest{}, CodeNotARepository, "isn't in a git repository"},
		"no such directory":    {filepath.Join(outside, "gone"), WorktreeRequest{}, CodeNotARepository, "isn't a folder"},
		"a branch that exists": {f.repo, WorktreeRequest{Branch: "taken"}, CodeWorktreeFailed, "already exists"},
		"a ref that doesn't":   {f.repo, WorktreeRequest{From: "no-such-ref"}, CodeWorktreeFailed, "no-such-ref"},
		"an option as a ref":   {f.repo, WorktreeRequest{From: "--orphan"}, CodeInvalidRequest, "worktree.from"},
		"a copy outside":       {f.repo, WorktreeRequest{Copy: []string{"../secrets"}}, CodeInvalidRequest, "worktree.copy"},
		"an absolute copy":     {f.repo, WorktreeRequest{Copy: []string{"/etc/passwd"}}, CodeInvalidRequest, "worktree.copy"},
		"a name with a slash":  {f.repo, WorktreeRequest{Name: "../api"}, CodeInvalidRequest, "worktree.name"},
		"a name of dots":       {f.repo, WorktreeRequest{Name: ".."}, CodeInvalidRequest, "worktree.name"},
	} {
		t.Run(name, func(t *testing.T) {
			response := f.promptWithWorktree(t, "cnv_1", test.directory, test.worktree)
			if response.Error == nil || response.Error.Code != test.code || !strings.Contains(response.Error.Message, test.message) {
				t.Fatalf("prompt = %+v, want %s saying %q", response.Error, test.code, test.message)
			}
			if status := f.call(t, Request{Command: CommandStatus, Conversation: "cnv_1"}); status.Error == nil || status.Error.Code != CodeUnknownConversation {
				t.Errorf("the conversation was made: %+v", status)
			}
		})
	}
}

func TestRemovingAWorktreeKeepsItsBranchAndRefusesChanges(t *testing.T) {
	f := newWorktreeFixture(t)

	response := f.promptWithWorktree(t, "cnv_1", f.repo, WorktreeRequest{Copy: []string{".env", "config/local"}})
	if !response.OK {
		t.Fatalf("prompt = %+v", response.Error)
	}
	f.waitFor(t, "cnv_1", finished(1))
	path := response.Worktree.Path
	remove := func(force bool) Response {
		return f.call(t, Request{Command: CommandRemoveWorktree, Conversation: "cnv_1", Path: path, Force: force})
	}

	// What was copied in isn't a change, even unignored.
	if err := os.WriteFile(filepath.Join(path, ".gitignore"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(path, "new.txt"), "new", 0o644)
	refused := remove(false)
	if refused.Error == nil || refused.Error.Code != CodeWorktreeDirty || !strings.Contains(refused.Error.Message, "2 files") {
		t.Fatalf("remove = %+v, want worktree_dirty for 2 files", refused.Error)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("the worktree went: %v", err)
	}

	if response := remove(true); !response.OK {
		t.Fatalf("remove with force = %+v", response.Error)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the worktree is still there: %v", err)
	}
	if list := runGit(t, f.repo, "worktree", "list"); strings.Contains(list, path) {
		t.Errorf("the repository still lists it: %s", list)
	}
	if branches := runGit(t, f.repo, "branch", "--list", "lewdev/cnv_1"); branches == "" {
		t.Error("the branch was deleted")
	}
	if _, err := os.Stat(filepath.Dir(path)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the repository's worktrees' folder is still there, empty: %v", err)
	}

	// One already gone is removed all the same.
	if response := remove(false); !response.OK {
		t.Errorf("removing it again = %+v", response.Error)
	}
}

func TestAWorktreeIsntRemovedMidTurnOrOutsideTheWorktrees(t *testing.T) {
	f := newWorktreeFixture(t)

	response := f.prompt(t, AgentClaudeCode, "cnv_1", "slow", func(r *Request) {
		r.Directory = f.repo
		r.Worktree = &WorktreeRequest{}
	})
	if !response.OK {
		t.Fatalf("prompt = %+v", response.Error)
	}
	f.waitFor(t, "cnv_1", ofType(EventText))

	refused := f.call(t, Request{Command: CommandRemoveWorktree, Conversation: "cnv_1", Path: response.Worktree.Path})
	if refused.Error == nil || refused.Error.Code != CodeTurnRunning {
		t.Errorf("mid-turn = %+v, want turn_running", refused.Error)
	}

	for _, path := range []string{f.repo, filepath.Join(f.workspace, ".worktrees"), filepath.Join(f.workspace, ".worktrees", "..", "api"), "relative"} {
		response := f.call(t, Request{Command: CommandRemoveWorktree, Conversation: "cnv_2", Path: path})
		if response.Error == nil || response.Error.Code != CodeInvalidRequest {
			t.Errorf("removing %s = %+v, want invalid_request", path, response.Error)
		}
	}
	if _, err := os.Stat(f.repo); err != nil {
		t.Errorf("the repository went: %v", err)
	}
}

func TestTheWorktreeRequestIsSentAsJSON(t *testing.T) {
	data, _ := json.Marshal(Request{Command: CommandPrompt, Worktree: &WorktreeRequest{}})
	if !strings.Contains(string(data), `"worktree":{}`) {
		t.Errorf("request = %s", data)
	}
}
