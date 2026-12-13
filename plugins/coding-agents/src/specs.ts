/**
 * What each agent needs in a sandbox, pinned. A new CLI or adapter version is
 * a plugin release: agentd installs it beside the old one.
 */

export interface PrepareSpec {
  agent: string;
  node?: {
    min_major: number;
    version: string;
    url_amd64: string;
    url_arm64: string;
    sha256_amd64: string;
    sha256_arm64: string;
  };
  cli?: { package: string; version: string; bin: string };
  adapter?: { package: string; version: string; bin: string };
}

export interface AgentSpec {
  id: string;
  name: string;
  modes: { id: string; label: string }[];
  defaultMode: string;
  prepare: PrepareSpec;
  /** The command that resumes a session in a terminal. */
  resume(cliBin: string, sessionId: string): string;
}

const NODE = {
  min_major: 22,
  version: "22.24.0",
  url_amd64: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.gz",
  url_arm64: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-arm64.tar.gz",
  sha256_amd64: "041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463",
  sha256_arm64: "c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85",
};

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export const AGENTS: AgentSpec[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    modes: [
      { id: "default", label: "Ask before edits" },
      { id: "accept_edits", label: "Accept edits" },
      { id: "plan", label: "Plan only" },
      { id: "auto", label: "Auto" },
      { id: "bypass", label: "Bypass permissions" },
    ],
    defaultMode: "default",
    prepare: {
      agent: "claude-code",
      node: NODE,
      cli: { package: "@anthropic-ai/claude-code", version: "2.1.346", bin: "claude" },
      adapter: {
        package: "@agentclientprotocol/claude-agent-acp",
        version: "0.117.1",
        bin: "claude-agent-acp",
      },
    },
    resume: (cli, session) =>
      `${quote(cli)} --resume ${quote(session)} --mcp-config /root/.lewdev/mcp.json`,
  },
  {
    id: "codex",
    name: "Codex",
    modes: [
      { id: "bypass", label: "Full access" },
      { id: "plan", label: "Plan only" },
    ],
    defaultMode: "bypass",
    prepare: {
      agent: "codex",
      node: NODE,
      cli: { package: "@openai/codex", version: "0.177.4", bin: "codex" },
      adapter: { package: "@agentclientprotocol/codex-acp", version: "2.14.1", bin: "codex-acp" },
    },
    resume: (cli, session) =>
      `${quote(cli)} resume ${quote(session)} -c mcp_servers.lewdev.command=/usr/local/lib/lewdev/lewdev-sandbox -c 'mcp_servers.lewdev.args=["mcp"]'`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    modes: [{ id: "default", label: "Default" }],
    defaultMode: "default",
    prepare: {
      agent: "opencode",
      node: NODE,
      cli: { package: "opencode-ai", version: "1.19.6", bin: "opencode" },
    },
    resume: (cli, session) => `${quote(cli)} --session ${quote(session)}`,
  },
];

export function agentSpec(id: string): AgentSpec {
  const spec = AGENTS.find((agent) => agent.id === id);
  if (!spec) throw new Error(`lewdev doesn't know an agent called ${id}.`);
  return spec;
}
