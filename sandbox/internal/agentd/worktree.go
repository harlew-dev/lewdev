package agentd

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// gitTimeout bounds each git command a worktree runs, a checkout of a large
// repository included.
const gitTimeout = 2 * time.Minute

// WorktreeRequest asks, with a conversation's first prompt, for a git
// worktree of its own: of the repository its directory is in, on a new
// branch, Branch (lewdev/<conversation> by default), from From (what the
// repository has checked out by default), with Copy, untracked paths
// relative to the repository's top folder, copied into it, in a folder
// called Name (the conversation's id by default) in its repository's folder
// in the worktrees folder.
type WorktreeRequest struct {
	Branch string   `json:"branch,omitempty"`
	From   string   `json:"from,omitempty"`
	Copy   []string `json:"copy,omitempty"`
	Name   string   `json:"name,omitempty"`
}

// worktreeName is the folder names a worktree may be given: letters, digits,
// dots, underscores and hyphens, up to 100 of them.
var worktreeName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)

// Worktree is a conversation's own git worktree: where it is, its branch and
// what it was made from (a branch's name, or a commit), the repository it's
// a worktree of, and the agent's directory in it.
type Worktree struct {
	Path       string `json:"path"`
	Branch     string `json:"branch"`
	From       string `json:"from"`
	Repository string `json:"repository"`
	Directory  string `json:"directory"`
}

// worktreeMeta is what's kept of a conversation's worktree: the worktree,
// and the paths copied into it, which don't count as changes in it.
type worktreeMeta struct {
	Worktree
	Copy []string `json:"copy,omitempty"`
}

// gitError is a git command that failed, with what it wrote to stderr.
type gitError struct {
	args   []string
	stderr string
	err    error
}

func (e *gitError) Error() string {
	if e.stderr != "" {
		return e.stderr
	}

	return fmt.Sprintf("git %s: %v", strings.Join(e.args, " "), e.err)
}

func (e *gitError) Unwrap() error {
	return e.err
}

// git runs git non-interactively, without a terminal to prompt on, and
// returns its stdout, trimmed.
func git(ctx context.Context, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, gitTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never")
	// A hook git started that keeps its output open doesn't hold it up.
	cmd.WaitDelay = 5 * time.Second
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			err = fmt.Errorf("timed out after %s: %w", gitTimeout, ctx.Err())
		}
		return "", &gitError{args: args, stderr: strings.TrimSpace(stderr.String()), err: err}
	}

	return strings.TrimRight(stdout.String(), "\n"), nil
}

// worktreeFailed is a worktree git couldn't make or remove, with why.
func worktreeFailed(err error) *Error {
	if errors.Is(err, exec.ErrNotFound) {
		return &Error{Code: CodeWorktreeFailed, Message: "git isn't installed in the sandbox, so the conversation can't have a worktree."}
	}

	return &Error{Code: CodeWorktreeFailed, Message: "git couldn't make the conversation's worktree: " + err.Error()}
}

// checkWorktreeRequest refuses what a worktree request may not ask for:
// options passed as a branch or ref, copies outside the repository, and a
// name that isn't one folder's.
func checkWorktreeRequest(request WorktreeRequest) error {
	if request.Name != "" && (!worktreeName.MatchString(request.Name) || request.Name == "." || request.Name == ".." || strings.HasPrefix(request.Name, "-")) {
		return &Error{Code: CodeInvalidRequest, Message: "worktree.name must be 1 to 100 letters, digits, dots, underscores or hyphens, not starting with -."}
	}
	if strings.HasPrefix(request.Branch, "-") {
		return &Error{Code: CodeInvalidRequest, Message: "worktree.branch can't start with -."}
	}
	if strings.HasPrefix(request.From, "-") {
		return &Error{Code: CodeInvalidRequest, Message: "worktree.from can't start with -."}
	}
	for _, path := range request.Copy {
		if path == "" || filepath.IsAbs(path) || slices.Contains(strings.Split(filepath.ToSlash(path), "/"), "..") {
			return &Error{Code: CodeInvalidRequest, Message: fmt.Sprintf("worktree.copy's %q must be a path relative to the repository's top folder, without .. in it.", path)}
		}
	}

	return nil
}

// addWorktree makes a conversation's worktree, of the repository directory
// is in, at its place in the daemon's worktrees folder, in a folder of the
// repository's own (its main checkout's name), and returns it with
// the agent's directory in it: directory's own place in the repository. One
// already made for the conversation, as by a first prompt sent again, is
// taken as it is: for a named one, only when it's on the branch it'd be
// made on, as another's with that name isn't.
func (d *Daemon) addWorktree(ctx context.Context, conversationID, directory string, request WorktreeRequest) (*worktreeMeta, error) {
	if err := checkWorktreeRequest(request); err != nil {
		return nil, err
	}

	notARepository := &Error{Code: CodeNotARepository, Message: fmt.Sprintf("%s isn't in a git repository, so the conversation can't have a worktree of it.", directory)}
	if info, err := os.Stat(directory); err != nil || !info.IsDir() {
		notARepository.Message = fmt.Sprintf("%s isn't a folder, so the conversation can't have a worktree of its repository.", directory)
		return nil, notARepository
	}
	root, err := git(ctx, "-C", directory, "rev-parse", "--show-toplevel")
	if errors.Is(err, exec.ErrNotFound) {
		return nil, worktreeFailed(err)
	}
	if err != nil || root == "" {
		return nil, notARepository
	}
	real, err := filepath.EvalSymlinks(directory)
	if err != nil {
		return nil, notARepository
	}
	relative, err := filepath.Rel(root, real)
	if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return nil, notARepository
	}

	folder := filepath.Join(d.config.WorktreesDir, repositoryFolder(ctx, root))
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return nil, &Error{Code: CodeInternal, Message: "making the worktrees' folder: " + err.Error()}
	}
	path := filepath.Join(folder, valueOr(request.Name, conversationID))
	worktree := &worktreeMeta{
		Worktree: Worktree{Path: path, Branch: valueOr(request.Branch, "lewdev/"+conversationID), From: request.From, Repository: root, Directory: filepath.Join(path, relative)},
		Copy:     request.Copy,
	}

	if _, err := os.Lstat(path); err == nil {
		branch, ok := registeredWorktree(ctx, root, path)
		if request.Name != "" && (!ok || branch != worktree.Branch) {
			return nil, &Error{Code: CodeWorktreeFailed, Message: fmt.Sprintf("There's a worktree named %s already, in %s.", request.Name, path)}
		}
		if !ok {
			return nil, &Error{Code: CodeWorktreeFailed, Message: fmt.Sprintf("%s already exists, and isn't a worktree of %s.", path, root)}
		}
		if branch != "" {
			worktree.Branch = branch
		}
		if worktree.From == "" {
			worktree.From, _ = checkedOut(ctx, root)
		}
		return worktree, nil
	}

	if worktree.From == "" {
		from, err := checkedOut(ctx, root)
		if err != nil {
			return nil, worktreeFailed(err)
		}
		worktree.From = from
	}
	if _, err := git(ctx, "-C", root, "worktree", "add", "-b", worktree.Branch, path, worktree.From); err != nil {
		return nil, worktreeFailed(err)
	}

	for _, entry := range request.Copy {
		if err := copyPath(filepath.Join(root, entry), filepath.Join(path, entry)); err != nil {
			return nil, &Error{Code: CodeWorktreeFailed, Message: fmt.Sprintf("Copying %s into the worktree failed: %v", entry, err)}
		}
	}

	return worktree, nil
}

// repositoryFolder is the name of the folder a repository's worktrees go in:
// its main checkout's, as root may be one of its worktrees, or root's own
// when git can't say.
func repositoryFolder(ctx context.Context, root string) string {
	common, err := git(ctx, "-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err == nil && filepath.Base(common) == ".git" {
		return filepath.Base(filepath.Dir(common))
	}

	return filepath.Base(root)
}

// checkedOut is what the repository has checked out: its branch's name, or
// the commit when it has none checked out.
func checkedOut(ctx context.Context, root string) (string, error) {
	branch, err := git(ctx, "-C", root, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return "", err
	}
	if branch != "HEAD" {
		return branch, nil
	}

	return git(ctx, "-C", root, "rev-parse", "HEAD")
}

// registeredWorktree says whether path is one of the repository's worktrees,
// and which branch it has checked out.
func registeredWorktree(ctx context.Context, root, path string) (string, bool) {
	list, err := git(ctx, "-C", root, "worktree", "list", "--porcelain")
	if err != nil {
		return "", false
	}
	want := realPath(path)
	found := false
	for line := range strings.SplitSeq(list, "\n") {
		if value, ok := strings.CutPrefix(line, "worktree "); ok {
			if found {
				return "", true
			}
			found = realPath(value) == want
			continue
		}
		if branch, ok := strings.CutPrefix(line, "branch "); ok && found {
			return strings.TrimPrefix(branch, "refs/heads/"), true
		}
	}

	return "", found
}

// realPath is path with its links resolved, or path as it is when they
// can't be.
func realPath(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}

	return filepath.Clean(path)
}

// copyPath copies a file, link or folder, recursively, keeping its modes.
// One that's missing is skipped.
func copyPath(from, to string) error {
	info, err := os.Lstat(from)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}

	switch {
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := os.Readlink(from)
		if err != nil {
			return err
		}
		os.Remove(to)
		return os.Symlink(target, to)
	case info.IsDir():
		if err := os.MkdirAll(to, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(from)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := copyPath(filepath.Join(from, entry.Name()), filepath.Join(to, entry.Name())); err != nil {
				return err
			}
		}
		return os.Chmod(to, info.Mode().Perm())
	case info.Mode().IsRegular():
		return copyFile(from, to, info.Mode().Perm())
	default:
		// Sockets, pipes and devices aren't copied.
		return nil
	}
}

func copyFile(from, to string, mode fs.FileMode) error {
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer source.Close()

	target, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(target, source); err != nil {
		target.Close()
		return err
	}
	if err := target.Close(); err != nil {
		return err
	}

	return os.Chmod(to, mode)
}

// removeWorktree removes a conversation's worktree, refusing while a turn
// runs, or, unless force, while it has changes other than the paths copied
// into it. The branch stays, and its repository's folder goes with its last
// worktree. A worktree already gone is removed all the same.
func (d *Daemon) removeWorktree(ctx context.Context, request Request) error {
	d.mu.Lock()
	c := d.conversations[request.Conversation]
	d.mu.Unlock()

	path := request.Path
	var kept *worktreeMeta
	if c != nil {
		c.mu.Lock()
		busy := c.turn != nil || c.starting || c.steering > 0 || len(c.pending) > 0 || len(c.meta.Queue) > 0
		if c.meta.Worktree != nil {
			copied := *c.meta.Worktree
			kept = &copied
		}
		c.mu.Unlock()
		if busy {
			return &Error{Code: CodeTurnRunning, Message: "A turn is running in this conversation. Wait for it to finish, or cancel it, before removing its worktree."}
		}
		if path == "" && kept != nil {
			path = kept.Path
		}
	}
	if path == "" || !filepath.IsAbs(path) {
		return &Error{Code: CodeInvalidRequest, Message: "path must be the worktree's absolute path."}
	}
	path = filepath.Clean(path)
	relative, err := filepath.Rel(d.config.WorktreesDir, path)
	if err != nil || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return &Error{Code: CodeInvalidRequest, Message: fmt.Sprintf("path must be in %s.", d.config.WorktreesDir)}
	}

	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		if kept != nil && kept.Path == path {
			if _, err := git(ctx, "-C", kept.Repository, "worktree", "prune"); err != nil {
				d.logger.Warn("pruning a repository's worktrees", "conversation", request.Conversation, "error", err)
			}
		}
		return nil
	}

	commonDir, err := git(ctx, "-C", path, "rev-parse", "--git-common-dir")
	if err != nil {
		return &Error{Code: CodeWorktreeFailed, Message: fmt.Sprintf("%s isn't a git worktree: %v", path, err)}
	}
	if !filepath.IsAbs(commonDir) {
		commonDir = filepath.Join(path, commonDir)
	}

	if !request.Force {
		var copied []string
		if kept != nil && kept.Path == path {
			copied = kept.Copy
		}
		changed, err := worktreeChanges(ctx, path, copied)
		if err != nil {
			return &Error{Code: CodeWorktreeFailed, Message: "git couldn't read the worktree's changes: " + err.Error()}
		}
		if changed > 0 {
			files := "files"
			if changed == 1 {
				files = "file"
			}
			return &Error{Code: CodeWorktreeDirty, Message: fmt.Sprintf("The conversation's worktree has uncommitted changes in %d %s. Commit or discard them, or delete it with force to lose them.", changed, files)}
		}
	}

	if _, err := git(ctx, "--git-dir", commonDir, "worktree", "remove", "--force", path); err != nil {
		return &Error{Code: CodeWorktreeFailed, Message: "git couldn't remove the conversation's worktree: " + err.Error()}
	}
	if _, err := git(ctx, "--git-dir", commonDir, "worktree", "prune"); err != nil {
		d.logger.Warn("pruning a repository's worktrees", "conversation", request.Conversation, "error", err)
	}
	// Only gone when empty.
	if parent := filepath.Dir(path); parent != d.config.WorktreesDir {
		os.Remove(parent)
	}

	return nil
}

// worktreeChanges counts the files git status lists in a worktree, but those
// in the paths copied into it.
func worktreeChanges(ctx context.Context, path string, copied []string) (int, error) {
	out, err := git(ctx, "-C", path, "status", "--porcelain", "-z", "--untracked-files=all")
	if err != nil {
		return 0, err
	}

	changed := 0
	fields := strings.Split(out, "\x00")
	for i := 0; i < len(fields); i++ {
		entry := fields[i]
		if len(entry) < 4 {
			continue
		}
		status, file := entry[:2], entry[3:]
		// A rename or copy is followed by the path it came from.
		if strings.ContainsAny(status, "RC") {
			i++
		}
		if slices.ContainsFunc(copied, func(c string) bool {
			c = strings.TrimSuffix(filepath.ToSlash(filepath.Clean(c)), "/")
			return file == c || strings.HasPrefix(file, c+"/")
		}) {
			continue
		}
		changed++
	}

	return changed, nil
}
