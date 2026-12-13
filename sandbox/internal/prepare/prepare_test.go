package prepare

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// fakeNPM "installs" a package by making its binary, named as the package's
// last part, in --prefix, and records each install, with the PATH it ran
// with, in npm.log beside it.
const fakeNPM = `#!/bin/sh
prefix=""
last=""
while [ $# -gt 0 ]; do
	case "$1" in
		--prefix) prefix="$2"; shift ;;
		*) last="$1" ;;
	esac
	shift
done
echo "$prefix $last $PATH" >> "$(dirname "$0")/npm.log"
case "$last" in *broken*) echo "npm ERR! 404 Not Found" >&2; exit 1 ;; esac
pkg="${last%@*}"
bin="${pkg##*/}"
mkdir -p "$prefix/node_modules/.bin"
printf '#!/bin/sh\necho %s\n' "$bin" > "$prefix/node_modules/.bin/$bin"
chmod +x "$prefix/node_modules/.bin/$bin"
`

type world struct {
	bin     string // the fake PATH
	options Options
}

// newWorld is a sandbox with fake npm and node of the version given (none
// for empty) on its PATH.
func newWorld(t *testing.T, systemNode string) *world {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "bin")
	os.MkdirAll(bin, 0o755)
	if err := os.WriteFile(filepath.Join(bin, "npm"), []byte(fakeNPM), 0o755); err != nil {
		t.Fatal(err)
	}
	if systemNode != "" {
		os.WriteFile(filepath.Join(bin, "node"), []byte("#!/bin/sh\necho "+systemNode+"\n"), 0o755)
	}

	return &world{bin: bin, options: Options{
		LibDir:    filepath.Join(dir, "lib"),
		StatusDir: filepath.Join(dir, "home", "prepare"),
		Arch:      "amd64",
		Environ:   []string{"PATH=" + bin + ":/usr/bin:/bin", "HOME=" + dir},
	}}
}

func (w *world) npmInstalls() []string {
	data, _ := os.ReadFile(filepath.Join(w.bin, "npm.log"))
	var out []string
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		if line != "" {
			out = append(out, line)
		}
	}
	return out
}

func claudeSpec() Spec {
	return Spec{
		Agent:   "claude-code",
		Node:    &Node{MinMajor: 22},
		CLI:     &Package{Package: "@anthropic-ai/claude", Version: "2.1.0", Bin: "claude"},
		Adapter: &Package{Package: "@agentclientprotocol/claude-agent-acp", Version: "0.94.0", Bin: "claude-agent-acp"},
	}
}

// nodeTarball is a gzipped tarball as Node's: a top folder holding
// bin/node, which says it's version, and a link to it.
func nodeTarball(t *testing.T, version string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	top := "node-v" + version + "-linux-x64/"
	script := []byte("#!/bin/sh\necho v" + version + "\n")
	tw.WriteHeader(&tar.Header{Name: top, Typeflag: tar.TypeDir, Mode: 0o755})
	tw.WriteHeader(&tar.Header{Name: top + "bin/", Typeflag: tar.TypeDir, Mode: 0o755})
	tw.WriteHeader(&tar.Header{Name: top + "bin/node", Typeflag: tar.TypeReg, Mode: 0o755, Size: int64(len(script))})
	tw.Write(script)
	tw.WriteHeader(&tar.Header{Name: top + "bin/nodejs", Typeflag: tar.TypeSymlink, Linkname: "node"})
	tw.Close()
	gz.Close()

	return buf.Bytes()
}

func serve(t *testing.T, body []byte) (*httptest.Server, string) {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/node.tar.gz" {
			http.NotFound(w, r)
			return
		}
		w.Write(body)
	}))
	t.Cleanup(server.Close)
	sum := sha256.Sum256(body)

	return server, hex.EncodeToString(sum[:])
}

func TestASystemNodeNewEnoughIsUsedAndThePackagesInstalled(t *testing.T) {
	w := newWorld(t, "v22.3.0")

	status := Run(context.Background(), w.options, claudeSpec())
	if status.State != StateReady || status.Step != StepDone || status.Error != "" {
		t.Fatalf("status = %+v", status)
	}
	if status.NodeBin != filepath.Join(w.bin, "node") {
		t.Errorf("node_bin = %s", status.NodeBin)
	}
	if want := filepath.Join(w.options.LibDir, "agents", "claude-code", "2.1.0", "node_modules", ".bin", "claude"); status.CLIBin != want {
		t.Errorf("cli_bin = %s, want %s", status.CLIBin, want)
	}
	if want := filepath.Join(w.options.LibDir, "acp", "agentclientprotocol-claude-agent-acp", "0.94.0", "node_modules", ".bin", "claude-agent-acp"); status.AdapterBin != want {
		t.Errorf("adapter_bin = %s, want %s", status.AdapterBin, want)
	}

	saved, ok := ReadStatus(w.options.StatusDir, "claude-code")
	if !ok || saved.State != StateReady || saved.AdapterBin != status.AdapterBin || saved.UpdatedAt.IsZero() {
		t.Errorf("saved status = %+v", saved)
	}
	installs := w.npmInstalls()
	if len(installs) != 2 || !strings.Contains(installs[0], "@anthropic-ai/claude@2.1.0") || !strings.Contains(installs[1], "@agentclientprotocol/claude-agent-acp@0.94.0") {
		t.Errorf("npm installs = %v", installs)
	}

	// Again, everything is there.
	if again := Run(context.Background(), w.options, claudeSpec()); again.State != StateReady || len(w.npmInstalls()) != 2 {
		t.Errorf("again: %+v, installs %v", again, w.npmInstalls())
	}
}

func TestAnOldSystemNodeIsReplacedByTheSpecsDownload(t *testing.T) {
	w := newWorld(t, "v18.19.0")
	body := nodeTarball(t, "22.11.0")
	server, sum := serve(t, body)

	spec := claudeSpec()
	spec.Node = &Node{MinMajor: 22, Version: "22.11.0", URLAmd64: server.URL + "/node.tar.gz", SHA256Amd64: sum, URLArm64: server.URL + "/missing", SHA256Arm64: "00"}
	status := Run(context.Background(), w.options, spec)
	if status.State != StateReady {
		t.Fatalf("status = %+v", status)
	}
	want := filepath.Join(w.options.LibDir, "node-22.11.0", "bin", "node")
	if status.NodeBin != want {
		t.Errorf("node_bin = %s, want %s", status.NodeBin, want)
	}
	if target, err := os.Readlink(filepath.Join(w.options.LibDir, "node-22.11.0", "bin", "nodejs")); err != nil || target != "node" {
		t.Errorf("the link = %s, %v", target, err)
	}
	// npm ran with the downloaded node first on its PATH.
	for _, install := range w.npmInstalls() {
		if !strings.Contains(install, " "+filepath.Dir(want)+":") {
			t.Errorf("npm's PATH: %s", install)
		}
	}
}

func TestADownloadWhoseSHA256DoesntMatchFails(t *testing.T) {
	w := newWorld(t, "v18.0.0")
	server, _ := serve(t, nodeTarball(t, "22.11.0"))

	spec := claudeSpec()
	spec.Node = &Node{MinMajor: 22, Version: "22.11.0", URLAmd64: server.URL + "/node.tar.gz", SHA256Amd64: strings.Repeat("ab", 32)}
	status := Run(context.Background(), w.options, spec)
	if status.State != StateFailed || status.Step != StepNode || !strings.Contains(status.Error, "SHA-256") {
		t.Fatalf("status = %+v", status)
	}
	if _, err := os.Stat(filepath.Join(w.options.LibDir, "node-22.11.0")); !os.IsNotExist(err) {
		t.Errorf("the bad download was extracted: %v", err)
	}
	if saved, _ := ReadStatus(w.options.StatusDir, "claude-code"); saved.State != StateFailed {
		t.Errorf("saved = %+v", saved)
	}
	if len(w.npmInstalls()) != 0 {
		t.Errorf("npm ran after the failure: %v", w.npmInstalls())
	}
}

func TestAFailedInstallSaysWhereAndWhy(t *testing.T) {
	w := newWorld(t, "v22.0.0")
	spec := claudeSpec()
	spec.Adapter.Package = "@example/broken-acp"

	status := Run(context.Background(), w.options, spec)
	if status.State != StateFailed || status.Step != StepAdapter || !strings.Contains(status.Error, "404 Not Found") || status.CLIBin == "" {
		t.Errorf("status = %+v", status)
	}
}

func TestAnAgentWhoseCLIIsItsAdapterNeedsNoAdapter(t *testing.T) {
	w := newWorld(t, "v20.0.0")
	spec := Spec{Agent: "opencode", CLI: &Package{Package: "opencode", Version: "1.0.0", Bin: "opencode"}}

	status := Run(context.Background(), w.options, spec)
	if status.State != StateReady || status.AdapterBin != "" || !strings.HasSuffix(status.CLIBin, "/agents/opencode/1.0.0/node_modules/.bin/opencode") {
		t.Errorf("status = %+v", status)
	}
}

func TestPreparesAtOnceInstallOnce(t *testing.T) {
	w := newWorld(t, "v22.0.0")

	var wg sync.WaitGroup
	statuses := make([]Status, 4)
	for i := range statuses {
		wg.Add(1)
		go func() {
			defer wg.Done()
			statuses[i] = Run(context.Background(), w.options, claudeSpec())
		}()
	}
	wg.Wait()
	for _, status := range statuses {
		if status.State != StateReady {
			t.Errorf("status = %+v", status)
		}
	}
	if installs := w.npmInstalls(); len(installs) != 2 {
		t.Errorf("npm installs = %v", installs)
	}
}

func TestASpecThatCouldEscapeIsRefused(t *testing.T) {
	w := newWorld(t, "v22.0.0")
	for name, spec := range map[string]Spec{
		"agent":   {Agent: "../etc"},
		"version": {Agent: "claude-code", CLI: &Package{Package: "x", Version: "../1", Bin: "x"}},
		"package": {Agent: "claude-code", CLI: &Package{Package: "x y", Version: "1", Bin: "x"}},
		"bin":     {Agent: "claude-code", CLI: &Package{Package: "x", Version: "1", Bin: "../x"}},
	} {
		if status := Run(context.Background(), w.options, spec); status.State != StateFailed {
			t.Errorf("%s: %+v", name, status)
		}
	}
}

func TestSanitize(t *testing.T) {
	if got := Sanitize("@agentclientprotocol/claude-agent-acp"); got != "agentclientprotocol-claude-agent-acp" {
		t.Errorf("Sanitize = %s", got)
	}
}
