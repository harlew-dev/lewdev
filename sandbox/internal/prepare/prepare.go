// Package prepare makes sure an agent can run in the sandbox: Node new
// enough for it, its CLI and its ACP adapter, each pinned, installed beside
// other versions under lewdev's lib directory. Two prepares of one agent at
// once, in one process or two, install once: the second waits for the
// first, then finds everything there.
package prepare

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Spec says what an agent needs. CLI or Adapter may be left out, as for an
// agent whose CLI is its own adapter.
type Spec struct {
	Agent   string   `json:"agent"`
	Node    *Node    `json:"node,omitempty"`
	CLI     *Package `json:"cli,omitempty"`
	Adapter *Package `json:"adapter,omitempty"`
}

// Node is the Node.js an agent needs: at least MinMajor, or else Version
// downloaded from the URL for the sandbox's architecture and checked
// against its SHA-256.
type Node struct {
	MinMajor    int    `json:"min_major"`
	Version     string `json:"version"`
	URLAmd64    string `json:"url_amd64"`
	URLArm64    string `json:"url_arm64"`
	SHA256Amd64 string `json:"sha256_amd64"`
	SHA256Arm64 string `json:"sha256_arm64"`
}

// Package is a pinned npm package and the binary it gives.
type Package struct {
	Package string `json:"package"`
	Version string `json:"version"`
	Bin     string `json:"bin"`
}

// States a prepare goes through.
const (
	StateInstalling = "installing"
	StateReady      = "ready"
	StateFailed     = "failed"
)

// Steps of a prepare, as a status names the one it's at or failed in.
const (
	StepNode    = "node"
	StepCLI     = "cli"
	StepAdapter = "adapter"
	StepDone    = "done"
)

// Status is an agent's preparation, as kept in <status dir>/<agent>.json.
type Status struct {
	Agent      string    `json:"agent"`
	State      string    `json:"state"`
	Step       string    `json:"step"`
	Error      string    `json:"error,omitempty"`
	NodeBin    string    `json:"node_bin,omitempty"`
	CLIBin     string    `json:"cli_bin,omitempty"`
	AdapterBin string    `json:"adapter_bin,omitempty"`
	UpdatedAt  time.Time `json:"updated_at"`
}

// Options are where a prepare installs, and how.
type Options struct {
	// LibDir holds what's installed: node-<v>/, agents/<agent>/<v>/ and
	// acp/<adapter>/<v>/.
	LibDir string

	// StatusDir holds each agent's status, its lock and its install log.
	StatusDir string

	// Arch is the sandbox's architecture, as GOARCH names it; empty is
	// this binary's.
	Arch string

	// HTTP downloads Node; nil is http.DefaultClient.
	HTTP *http.Client

	// Environ is the environment npm and node run with; nil is the
	// process's.
	Environ []string

	// Now is the clock; nil is time.Now.
	Now func() time.Time
}

// installTimeout bounds each npm install.
const installTimeout = 10 * time.Minute

var (
	agentPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	versionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$`)
	binPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	packagePattern = regexp.MustCompile(`^(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*$`)
)

// Check refuses a spec that couldn't be installed safely.
func (s Spec) Check() error {
	if !agentPattern.MatchString(s.Agent) {
		return errors.New("agent must be a name of letters, digits, ., _ and -")
	}
	if s.Node != nil && s.Node.Version != "" && !versionPattern.MatchString(s.Node.Version) {
		return errors.New("node.version isn't a version")
	}
	for name, p := range map[string]*Package{"cli": s.CLI, "adapter": s.Adapter} {
		if p == nil {
			continue
		}
		if !packagePattern.MatchString(p.Package) {
			return fmt.Errorf("%s.package isn't an npm package's name", name)
		}
		if !versionPattern.MatchString(p.Version) {
			return fmt.Errorf("%s.version must be a pinned version", name)
		}
		if !binPattern.MatchString(p.Bin) {
			return fmt.Errorf("%s.bin must be the name of the binary the package gives", name)
		}
	}

	return nil
}

// Sanitize makes a package's name a directory's: @scope/name is
// scope-name.
func Sanitize(pkg string) string {
	out := strings.Map(func(r rune) rune {
		if r < 128 && (r == '.' || r == '_' || r == '-' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z') {
			return r
		}
		return '-'
	}, pkg)

	return strings.TrimLeft(out, "-.")
}

// CLIPrefix and AdapterPrefix are where a spec's packages are installed.
func CLIPrefix(libDir, agent string, p Package) string {
	return filepath.Join(libDir, "agents", agent, p.Version)
}

func AdapterPrefix(libDir string, p Package) string {
	return filepath.Join(libDir, "acp", Sanitize(p.Package), p.Version)
}

// NodeDir is where a downloaded Node is extracted.
func NodeDir(libDir, version string) string {
	return filepath.Join(libDir, "node-"+version)
}

// ReadStatus reads an agent's status, if it was ever prepared.
func ReadStatus(statusDir, agent string) (Status, bool) {
	if !agentPattern.MatchString(agent) {
		return Status{}, false
	}
	data, err := os.ReadFile(filepath.Join(statusDir, agent+".json"))
	if err != nil {
		return Status{}, false
	}
	var status Status
	if json.Unmarshal(data, &status) != nil {
		return Status{}, false
	}

	return status, true
}

// Run prepares the agent the spec names, writing its status as it goes, and
// returns the status it ends with.
func Run(ctx context.Context, options Options, spec Spec) Status {
	p := &preparer{options: options, spec: spec}
	if p.options.Now == nil {
		p.options.Now = time.Now
	}
	if p.options.Arch == "" {
		p.options.Arch = runtime.GOARCH
	}
	if p.options.HTTP == nil {
		p.options.HTTP = http.DefaultClient
	}
	if p.options.Environ == nil {
		p.options.Environ = os.Environ()
	}
	p.status = Status{Agent: spec.Agent, State: StateInstalling, Step: StepNode}

	if err := spec.Check(); err != nil {
		p.status.State = StateFailed
		p.status.Error = err.Error()
		p.status.UpdatedAt = p.options.Now().UTC()
		return p.status
	}
	if err := os.MkdirAll(options.StatusDir, 0o700); err != nil {
		return p.fail(err)
	}

	unlock, err := lock(ctx, filepath.Join(options.StatusDir, spec.Agent+".lock"))
	if err != nil {
		return p.fail(err)
	}
	defer unlock()

	p.save()
	if err := p.run(ctx); err != nil {
		return p.fail(err)
	}
	p.status.State = StateReady
	p.status.Step = StepDone
	p.save()

	return p.status
}

type preparer struct {
	options Options
	spec    Spec
	status  Status
}

func (p *preparer) fail(err error) Status {
	p.status.State = StateFailed
	p.status.Error = err.Error()
	p.save()

	return p.status
}

func (p *preparer) save() {
	p.status.UpdatedAt = p.options.Now().UTC()
	data, err := json.MarshalIndent(p.status, "", "  ")
	if err != nil {
		return
	}
	path := filepath.Join(p.options.StatusDir, p.spec.Agent+".json")
	if os.WriteFile(path+".tmp", data, 0o600) == nil {
		os.Rename(path+".tmp", path)
	}
}

func (p *preparer) step(step string) {
	p.status.Step = step
	p.save()
}

func (p *preparer) run(ctx context.Context) error {
	p.step(StepNode)
	node, err := p.node(ctx)
	if err != nil {
		return err
	}
	p.status.NodeBin = node

	env := p.options.Environ
	if node != "" {
		env = prependPath(env, filepath.Dir(node))
	}

	if p.spec.CLI != nil {
		p.step(StepCLI)
		bin, err := p.install(ctx, env, CLIPrefix(p.options.LibDir, p.spec.Agent, *p.spec.CLI), *p.spec.CLI, false)
		if err != nil {
			return err
		}
		p.status.CLIBin = bin
	}
	if p.spec.Adapter != nil {
		p.step(StepAdapter)
		// Without the optional dependencies: the adapters bundle agents of
		// their own, which never run, as the CLI above is the one they're
		// pointed at.
		bin, err := p.install(ctx, env, AdapterPrefix(p.options.LibDir, *p.spec.Adapter), *p.spec.Adapter, true)
		if err != nil {
			return err
		}
		p.status.AdapterBin = bin
	}

	return nil
}

// node finds Node new enough for the spec: the sandbox's own, one extracted
// before, or the spec's, downloaded and checked now. Without a Node in the
// spec, it's the sandbox's own if there is one.
func (p *preparer) node(ctx context.Context) (string, error) {
	system, _ := lookPath("node", p.options.Environ)
	spec := p.spec.Node
	if spec == nil {
		return system, nil
	}
	if system != "" {
		if major, err := nodeMajor(ctx, system, p.options.Environ); err == nil && major >= spec.MinMajor {
			return system, nil
		}
	}
	if spec.Version == "" {
		return "", fmt.Errorf("the sandbox has no Node %d or later, and the spec names none to download", spec.MinMajor)
	}

	dir := NodeDir(p.options.LibDir, spec.Version)
	bin := filepath.Join(dir, "bin", "node")
	if executable(bin) {
		return bin, nil
	}

	url, sum := spec.URLAmd64, spec.SHA256Amd64
	if p.options.Arch == "arm64" {
		url, sum = spec.URLArm64, spec.SHA256Arm64
	}
	if url == "" || sum == "" {
		return "", fmt.Errorf("the spec has no Node download with its SHA-256 for %s", p.options.Arch)
	}
	if err := os.MkdirAll(p.options.LibDir, 0o755); err != nil {
		return "", err
	}
	archive, err := os.CreateTemp(p.options.LibDir, ".node-download-*")
	if err != nil {
		return "", err
	}
	defer os.Remove(archive.Name())
	defer archive.Close()

	if err := download(ctx, p.options.HTTP, url, archive, sum); err != nil {
		return "", err
	}
	staging, err := os.MkdirTemp(p.options.LibDir, ".node-"+spec.Version+"-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(staging)
	if err := extract(ctx, archive, staging); err != nil {
		return "", fmt.Errorf("extracting Node %s: %w", spec.Version, err)
	}
	if !executable(filepath.Join(staging, "bin", "node")) {
		return "", fmt.Errorf("the Node %s download has no bin/node", spec.Version)
	}
	if err := os.Chmod(staging, 0o755); err != nil {
		return "", err
	}
	if err := os.Rename(staging, dir); err != nil {
		return "", err
	}

	return bin, nil
}

// download writes url to file, checking its SHA-256.
func download(ctx context.Context, client *http.Client, url string, file *os.File, want string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("downloading Node: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("downloading Node from %s: %s", url, response.Status)
	}

	hash := sha256.New()
	if _, err := io.Copy(io.MultiWriter(file, hash), response.Body); err != nil {
		return fmt.Errorf("downloading Node: %w", err)
	}
	if got := hex.EncodeToString(hash.Sum(nil)); !strings.EqualFold(got, strings.TrimSpace(want)) {
		return fmt.Errorf("the Node download's SHA-256 is %s, not the %s the spec names", got, want)
	}

	return nil
}

// extract unpacks a Node tarball into dir, without its top folder: gzip
// here, xz with the sandbox's tar.
func extract(ctx context.Context, archive *os.File, dir string) error {
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}
	magic := make([]byte, 6)
	if _, err := io.ReadFull(archive, magic); err != nil {
		return err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}

	if !bytes.HasPrefix(magic, []byte{0x1f, 0x8b}) {
		output, err := exec.CommandContext(ctx, "tar", "-xf", archive.Name(), "-C", dir, "--strip-components=1", "--no-same-owner").CombinedOutput()
		if err != nil {
			return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(output)))
		}
		return nil
	}

	gz, err := gzip.NewReader(bufio.NewReader(archive))
	if err != nil {
		return err
	}
	defer gz.Close()

	// The root keeps what's extracted in dir, whatever its links say.
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()

	reader := tar.NewReader(gz)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}

		_, name, ok := strings.Cut(strings.TrimPrefix(header.Name, "./"), "/")
		name = strings.TrimSuffix(name, "/")
		if !ok || name == "" {
			continue
		}
		mode := os.FileMode(header.Mode).Perm()

		switch header.Typeflag {
		case tar.TypeDir:
			if err := root.MkdirAll(name, mode|0o700); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
				return err
			}
			file, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, mode)
			if err != nil {
				return err
			}
			_, err = io.Copy(file, reader)
			file.Close()
			if err != nil {
				return err
			}
		case tar.TypeSymlink:
			if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
				return err
			}
			root.Remove(name)
			if err := root.Symlink(header.Linkname, name); err != nil {
				return err
			}
		}
	}
}

// install npm-installs a package into prefix, unless its binary is there
// already, and returns the binary's path.
func (p *preparer) install(ctx context.Context, env []string, prefix string, pkg Package, omitOptional bool) (string, error) {
	bin := filepath.Join(prefix, "node_modules", ".bin", pkg.Bin)
	if executable(bin) {
		return bin, nil
	}

	npm, err := lookPath("npm", env)
	if err != nil {
		return "", fmt.Errorf("there's no npm to install %s with", pkg.Package)
	}
	if err := os.MkdirAll(prefix, 0o755); err != nil {
		return "", err
	}

	logPath := filepath.Join(p.options.StatusDir, p.spec.Agent+".log")
	output, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return "", err
	}
	defer output.Close()
	fmt.Fprintf(output, "\n# %s npm install %s@%s into %s\n", p.options.Now().UTC().Format(time.RFC3339), pkg.Package, pkg.Version, prefix)

	ctx, cancel := context.WithTimeout(ctx, installTimeout)
	defer cancel()
	args := []string{"install", "--prefix", prefix, "--no-fund", "--no-audit", "--no-save"}
	if omitOptional {
		args = append(args, "--omit=optional")
	}
	args = append(args, pkg.Package+"@"+pkg.Version)
	cmd := exec.CommandContext(ctx, npm, args...)
	cmd.Env = env
	cmd.Dir = prefix
	cmd.Stdout = output
	cmd.Stderr = output
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("installing %s@%s failed: %w.%s", pkg.Package, pkg.Version, err, logTail(logPath))
	}
	if !executable(bin) {
		return "", fmt.Errorf("installing %s@%s didn't give the sandbox %s", pkg.Package, pkg.Version, pkg.Bin)
	}

	return bin, nil
}

// nodeMajor is a node binary's major version.
func nodeMajor(ctx context.Context, node string, env []string) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--version")
	cmd.Env = env
	output, err := cmd.Output()
	if err != nil {
		return 0, err
	}
	version := strings.TrimPrefix(strings.TrimSpace(string(output)), "v")
	major, _, _ := strings.Cut(version, ".")

	return strconv.Atoi(major)
}

// lookPath finds a binary on env's PATH.
func lookPath(name string, env []string) (string, error) {
	path := ""
	for _, entry := range env {
		if value, ok := strings.CutPrefix(entry, "PATH="); ok {
			path = value
		}
	}
	for _, dir := range filepath.SplitList(path) {
		if dir == "" {
			continue
		}
		candidate := filepath.Join(dir, name)
		if executable(candidate) {
			return candidate, nil
		}
	}

	return "", exec.ErrNotFound
}

// prependPath puts dir first on env's PATH.
func prependPath(env []string, dir string) []string {
	out := make([]string, 0, len(env)+1)
	found := false
	for _, entry := range env {
		if value, ok := strings.CutPrefix(entry, "PATH="); ok {
			if !found {
				out = append(out, "PATH="+dir+string(filepath.ListSeparator)+value)
				found = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !found {
		out = append(out, "PATH="+dir+":/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
	}

	return out
}

// PrependPath puts dir first on env's PATH.
func PrependPath(env []string, dir string) []string {
	return prependPath(env, dir)
}

// lock takes the file's exclusive lock, waiting for another prepare to
// finish, and returns what releases it.
func lock(ctx context.Context, path string) (func(), error) {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	for {
		err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return func() {
				syscall.Flock(int(file.Fd()), syscall.LOCK_UN)
				file.Close()
			}, nil
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			file.Close()
			return nil, err
		}
		select {
		case <-ctx.Done():
			file.Close()
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func executable(path string) bool {
	info, err := os.Stat(path)

	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}

// logTail is the end of the install log, to explain a failure.
func logTail(path string) string {
	data, err := os.ReadFile(path)
	if err != nil || len(strings.TrimSpace(string(data))) == 0 {
		return ""
	}
	const keep = 2000
	if len(data) > keep {
		data = data[len(data)-keep:]
	}

	return " Its output ended: " + strings.TrimSpace(string(data))
}
