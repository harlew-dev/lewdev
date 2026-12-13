package agentd

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/harlew-dev/lewdev/sandbox/internal/prepare"
)

// installTimeout bounds installing an adapter.
const installTimeout = 5 * time.Minute

// adapterCommand finds the agent's adapter, as a program and its
// arguments: the one prepare installed, when the agent has been prepared;
// else the configured command, on the PATH or in the install directory, or
// installed there from its pinned npm package the first time it's missing,
// as a template may not have it.
func (d *Daemon) adapterCommand(agent string) ([]string, error) {
	if args, ok := d.preparedAdapter(agent); ok {
		return args, nil
	}
	if args, ok := d.installedAdapter(agent); ok {
		return args, nil
	}

	args := d.configuredAdapter(agent)
	if len(args) == 0 {
		return nil, fmt.Errorf("there's no adapter for %s", agent)
	}
	command := args[0]
	installed := filepath.Join(d.config.InstallDir, "node_modules", ".bin", command)

	pkg := d.config.Packages[agent]
	if pkg == "" {
		return nil, fmt.Errorf("the agent's adapter, %s, isn't installed in the sandbox. Prepare %s first", command, agent)
	}

	d.installMu.Lock()
	defer d.installMu.Unlock()
	if executable(installed) {
		return append([]string{installed}, args[1:]...), nil
	}

	npm, err := d.lookPath("npm")
	if err != nil {
		return nil, fmt.Errorf("the agent's adapter, %s, isn't installed in the sandbox, and there's no npm to install %s with", command, pkg)
	}
	if err := os.MkdirAll(d.config.InstallDir, 0o755); err != nil {
		return nil, fmt.Errorf("installing %s: %w", pkg, err)
	}

	logPath := filepath.Join(d.config.Dir, "install.log")
	output, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	defer output.Close()

	ctx, cancel := context.WithTimeout(context.Background(), installTimeout)
	defer cancel()

	// Without the optional dependencies: the adapters bundle agents of their
	// own, which never run, as the template's do.
	cmd := exec.CommandContext(ctx, npm, "install", "--prefix", d.config.InstallDir, "--omit=optional", "--no-fund", "--no-audit", pkg)
	cmd.Stdout = output
	cmd.Stderr = output
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("installing %s failed: %w.%s", pkg, err, logHint(logPath))
	}
	if !executable(installed) {
		return nil, fmt.Errorf("installing %s didn't give the sandbox %s", pkg, command)
	}

	return append([]string{installed}, args[1:]...), nil
}

// configuredAdapter is the agent's adapter command, split into its program
// and arguments.
func (d *Daemon) configuredAdapter(agent string) []string {
	return strings.Fields(d.config.Adapters[agent])
}

// installedAdapter finds the agent's adapter without installing it.
func (d *Daemon) installedAdapter(agent string) ([]string, bool) {
	if args, ok := d.preparedAdapter(agent); ok {
		return args, true
	}
	args := d.configuredAdapter(agent)
	if len(args) == 0 {
		return nil, false
	}
	command := args[0]
	if filepath.IsAbs(command) {
		return args, true
	}
	if path, err := d.lookPath(command); err == nil {
		return append([]string{path}, args[1:]...), true
	}
	installed := filepath.Join(d.config.InstallDir, "node_modules", ".bin", command)

	return append([]string{installed}, args[1:]...), executable(installed)
}

// prepared is the agent's prepare status, when it's ready.
func (d *Daemon) prepared(agent string) (prepare.Status, bool) {
	if d.config.PrepareDir == "" {
		return prepare.Status{}, false
	}
	status, ok := prepare.ReadStatus(d.config.PrepareDir, agent)

	return status, ok && status.State == prepare.StateReady
}

// preparedAdapter is the adapter prepare installed for the agent: its
// adapter package's binary, or its CLI, run with the configured adapter's
// arguments, for an agent whose CLI is its adapter, as `opencode acp`.
func (d *Daemon) preparedAdapter(agent string) ([]string, bool) {
	status, ok := d.prepared(agent)
	if !ok {
		return nil, false
	}
	if status.AdapterBin != "" && executable(status.AdapterBin) {
		return []string{status.AdapterBin}, true
	}
	args := d.configuredAdapter(agent)
	if status.CLIBin != "" && executable(status.CLIBin) && len(args) > 0 && filepath.Base(args[0]) == filepath.Base(status.CLIBin) {
		return append([]string{status.CLIBin}, args[1:]...), true
	}

	return nil, false
}

// preparedCLI is the agent's CLI: prepare's, else the one on the PATH.
func (d *Daemon) preparedCLI(agent string) (string, bool) {
	if status, ok := d.prepared(agent); ok && status.CLIBin != "" {
		return status.CLIBin, true
	}
	if name := agentCLIs[agent]; name != "" {
		if path, err := d.lookPath(name); err == nil {
			return path, true
		}
	}

	return "", false
}

// adapterEnviron is the environment the agent's adapter runs with: the login
// shell's, with the host's credentials from the env file, pointed at what
// prepare installed, with the agents' own settings.
func (d *Daemon) adapterEnviron(agent string) []string {
	environ := withEnvFile(d.environ(), d.config.EnvFile)
	if status, ok := d.prepared(agent); ok {
		if status.NodeBin != "" {
			path := filepath.Dir(status.NodeBin)
			if current := lastEnv(environ, "PATH"); current != "" {
				path += string(filepath.ListSeparator) + current
			}
			environ = append(environ, "PATH="+path)
		}
		if spec, err := specFor(agent); err == nil && spec.cliEnv != "" && status.CLIBin != "" {
			environ = append(environ, spec.cliEnv+"="+status.CLIBin)
		}
	}

	return adapterEnv(environ, d.lookPath)
}

// lastEnv is the last value environ gives key, which is the one that
// counts.
func lastEnv(environ []string, key string) string {
	value := ""
	for _, entry := range environ {
		if k, v, _ := strings.Cut(entry, "="); k == key {
			value = v
		}
	}

	return value
}

func executable(path string) bool {
	info, err := os.Stat(path)

	return err == nil && !info.IsDir() && info.Mode()&0o111 != 0
}
