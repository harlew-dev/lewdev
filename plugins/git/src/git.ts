/** git in a sandbox, through exec, and parsers for what it prints. */
import type { DiffFile, ExecResult, GitService, PluginContext } from "@lewdev/plugin-api";

export class GitError extends Error {}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface StatusEntry {
  path: string;
  /** Renames and copies: where it came from. */
  from?: string;
  /** The index's letter and the working tree's, as in `git status --short`. */
  index: string;
  worktree: string;
}

export interface Status {
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: StatusEntry[];
  unstaged: StatusEntry[];
  untracked: StatusEntry[];
  conflicted: StatusEntry[];
}

/** `git status --porcelain=v1 --branch -z`. */
export function parseStatus(output: string): Status {
  const status: Status = {
    branch: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
  };
  const parts = output.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (!part) continue;
    if (part.startsWith("## ")) {
      const head = part.slice(3);
      const match =
        /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(
          head,
        );
      if (match) {
        status.branch = head.startsWith("HEAD (no branch)") ? null : (match[1] ?? null);
        status.upstream = match[2] ?? null;
        for (const piece of (match[3] ?? "").split(", ")) {
          const [word, count] = piece.split(" ");
          if (word === "ahead") status.ahead = Number(count);
          if (word === "behind") status.behind = Number(count);
        }
      }
      continue;
    }
    const index = part[0] as string;
    const worktree = part[1] as string;
    const entry: StatusEntry = { path: part.slice(3), index, worktree };
    if (index === "R" || index === "C") {
      entry.from = parts[i + 1];
      i++;
    }
    const code = index + worktree;
    if (code === "??") status.untracked.push(entry);
    else if (code === "!!") continue;
    else if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(code))
      status.conflicted.push(entry);
    else {
      if (index !== " ") status.staged.push(entry);
      if (worktree !== " ") status.unstaged.push(entry);
    }
  }
  return status;
}

/** A unified diff split per file. */
export function parseDiff(output: string): DiffFile[] {
  const files: DiffFile[] = [];
  const chunks = output
    .split(/^(?=diff --git )/m)
    .filter((chunk) => chunk.startsWith("diff --git "));
  for (const chunk of chunks) {
    const plus = /^\+\+\+ (?:b\/)?(.+)$/m.exec(chunk)?.[1];
    const minus = /^--- (?:a\/)?(.+)$/m.exec(chunk)?.[1];
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(chunk);
    const path =
      plus && plus !== "/dev/null"
        ? plus
        : minus && minus !== "/dev/null"
          ? minus
          : (header?.[2] ?? "?");
    files.push({ path: path.replace(/\t$/, ""), patch: chunk.replace(/\n$/, "") });
  }
  return files;
}

export interface Commit {
  sha: string;
  short: string;
  author: string;
  when: string;
  subject: string;
  refs: string;
}

const LOG_FORMAT = "%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1f%D%x1e";

export function parseLog(output: string): Commit[] {
  return output
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [sha = "", short = "", author = "", when = "", subject = "", refs = ""] =
        record.split("\x1f");
      return { sha, short, author, when, subject, refs };
    });
}

export interface Branch {
  name: string;
  remote: boolean;
  current: boolean;
  upstream: string;
  track: string;
  subject: string;
  when: string;
}

const BRANCH_FORMAT =
  "%(HEAD)%1f%(refname)%1f%(refname:short)%1f%(upstream:short)%1f%(upstream:track)%1f%(contents:subject)%1f%(committerdate:relative)";

export function parseBranches(output: string): Branch[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [head = "", ref = "", name = "", upstream = "", track = "", subject = "", when = ""] =
        line.split("\x1f");
      return {
        name,
        remote: ref.startsWith("refs/remotes/"),
        current: head === "*",
        upstream,
        track,
        subject,
        when,
      };
    })
    .filter((branch) => !branch.name.endsWith("/HEAD") && branch.name !== "HEAD");
}

export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  main: boolean;
  locked: boolean;
}

export function parseWorktrees(output: string): Worktree[] {
  return output
    .split("\n\n")
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block, index) => {
      const lines = block.split("\n");
      const value = (key: string) =>
        lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1) ?? "";
      const branch = value("branch");
      return {
        path: value("worktree"),
        head: value("HEAD"),
        branch: branch ? branch.replace(/^refs\/heads\//, "") : null,
        main: index === 0,
        locked: lines.some((line) => line === "locked" || line.startsWith("locked ")),
      };
    });
}

/** A branch name git accepts: no spaces, no "..", no leading "-". */
export function checkBranchName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || /[\s~^:?*[\\]|\.\.|@\{|^-|\/$|\.lock$|^\.|\/\./.test(trimmed)) {
    throw new GitError(`${name || "That"} isn't a valid branch name.`);
  }
  return trimmed;
}

const MAX_DIFF = 2 * 1024 * 1024;

export class Git implements GitService {
  readonly #ctx: PluginContext;

  constructor(ctx: PluginContext) {
    this.#ctx = ctx;
  }

  async #author(): Promise<string> {
    const settings = await this.#ctx.settings.get();
    const name = typeof settings.authorName === "string" ? settings.authorName.trim() : "";
    const email = typeof settings.authorEmail === "string" ? settings.authorEmail.trim() : "";
    return [
      name && `-c user.name=${shellQuote(name)}`,
      email && `-c user.email=${shellQuote(email)}`,
    ]
      .filter(Boolean)
      .join(" ");
  }

  /** Runs git in a repository; throws with git's own message when it fails. */
  async run(
    sandboxId: string,
    dir: string,
    args: string,
    options: { timeoutSeconds?: number; allowFail?: boolean } = {},
  ): Promise<ExecResult> {
    if (!dir.startsWith("/")) throw new GitError("The repository's path must be absolute.");
    const command = `GIT_TERMINAL_PROMPT=0 GIT_PAGER=cat git -C ${shellQuote(dir)} ${await this.#author()} ${args}`;
    const result = await this.#ctx
      .sandbox(sandboxId)
      .exec(command, { timeoutSeconds: options.timeoutSeconds ?? 30 });
    if (result.timedOut) throw new GitError(`git ${args.split(" ")[0]} took too long.`);
    if (result.exitCode !== 0 && !options.allowFail) {
      const text = (result.stderr || result.stdout).trim();
      throw new GitError(
        text.split("\n").slice(-6).join("\n") || `git ${args.split(" ")[0]} failed.`,
      );
    }
    return result;
  }

  /** Repositories under a directory, a few levels deep, and the worktrees agents work in. */
  async repositories(sandboxId: string, root?: string): Promise<string[]> {
    // The home directory unless told otherwise: /root in most sandboxes.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: expanded by the sandbox's shell
    const where = root ? shellQuote(root) : '"${HOME:-/root}"';
    const result = await this.#ctx
      .sandbox(sandboxId)
      .exec(
        `command -v git >/dev/null || { echo "git isn't installed" >&2; exit 3; }; find ${where} -maxdepth 4 \\( -name node_modules -o -name .cache \\) -prune -o -name .git -print 2>/dev/null | head -50`,
        { timeoutSeconds: 20 },
      );
    if (result.exitCode === 3) throw new GitError("git isn't installed in this sandbox.");
    return result.stdout
      .split("\n")
      .filter(Boolean)
      .map((path) => path.replace(/\/\.git$/, ""))
      .sort();
  }

  async statusOf(sandboxId: string, dir: string): Promise<Status> {
    const result = await this.run(
      sandboxId,
      dir,
      "status --porcelain=v1 --branch -z --untracked-files=all",
    );
    return parseStatus(result.stdout);
  }

  async status(sandboxId: string, directory: string): Promise<{ branch: string; changed: number }> {
    const status = await this.statusOf(sandboxId, directory);
    const changed = new Set(
      [...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted].map(
        (entry) => entry.path,
      ),
    );
    return { branch: status.branch ?? "(detached)", changed: changed.size };
  }

  /** Changes against HEAD (staged and not), or only the staged ones, optionally for one path. */
  async diffFiles(
    sandboxId: string,
    dir: string,
    options: { staged?: boolean; path?: string } = {},
  ): Promise<DiffFile[]> {
    const path = options.path ? ` -- ${shellQuote(options.path)}` : "";
    let args: string;
    if (options.staged) args = `diff --cached --no-color --no-ext-diff${path}`;
    else {
      // Against HEAD when there is one; a new repository diffs its index.
      const head = await this.run(sandboxId, dir, "rev-parse --verify --quiet HEAD", {
        allowFail: true,
      });
      args =
        head.exitCode === 0
          ? `diff HEAD --no-color --no-ext-diff${path}`
          : `diff --cached --no-color --no-ext-diff${path}`;
    }
    const result = await this.run(sandboxId, dir, args);
    if (result.stdout.length > MAX_DIFF) {
      throw new GitError("The diff is too large to show here; look at it in a terminal.");
    }
    return parseDiff(result.stdout);
  }

  diff(sandboxId: string, directory: string): Promise<DiffFile[]> {
    return this.diffFiles(sandboxId, directory);
  }

  async show(
    sandboxId: string,
    dir: string,
    sha: string,
  ): Promise<{ commit: Commit | null; files: DiffFile[] }> {
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new GitError("That isn't a commit id.");
    const result = await this.run(
      sandboxId,
      dir,
      `show --no-color --no-ext-diff --format=${shellQuote(LOG_FORMAT)} ${sha}`,
    );
    const [head = "", ...rest] = result.stdout.split("\x1e");
    return { commit: parseLog(`${head}\x1e`)[0] ?? null, files: parseDiff(rest.join("\x1e")) };
  }

  async log(sandboxId: string, dir: string, limit = 100): Promise<Commit[]> {
    const result = await this.run(
      sandboxId,
      dir,
      `log -n ${Math.trunc(limit)} --format=${shellQuote(LOG_FORMAT)}`,
      {
        allowFail: true,
      },
    );
    // A repository without commits has no log.
    if (result.exitCode !== 0) {
      if (/does not have any commits|bad default revision/.test(result.stderr)) return [];
      throw new GitError(result.stderr.trim() || "git log failed.");
    }
    return parseLog(result.stdout);
  }

  async branches(sandboxId: string, dir: string): Promise<Branch[]> {
    const result = await this.run(
      sandboxId,
      dir,
      `for-each-ref --sort=-committerdate --format=${shellQuote(BRANCH_FORMAT)} refs/heads refs/remotes`,
    );
    return parseBranches(result.stdout);
  }

  async worktrees(sandboxId: string, dir: string): Promise<Worktree[]> {
    const result = await this.run(sandboxId, dir, "worktree list --porcelain");
    return parseWorktrees(result.stdout);
  }

  async stage(sandboxId: string, dir: string, path?: string): Promise<void> {
    await this.run(sandboxId, dir, path ? `add -A -- ${shellQuote(path)}` : "add -A");
  }

  async unstage(sandboxId: string, dir: string, path?: string): Promise<void> {
    const head = await this.run(sandboxId, dir, "rev-parse --verify --quiet HEAD", {
      allowFail: true,
    });
    const target = path ? ` -- ${shellQuote(path)}` : "";
    await this.run(
      sandboxId,
      dir,
      head.exitCode === 0 ? `reset -q HEAD${target}` : `rm -q --cached -r${target || " ."}`,
    );
  }

  /** Throws away a file's changes: back to HEAD, or deleted when it's untracked. */
  async discard(sandboxId: string, dir: string, path: string, untracked: boolean): Promise<void> {
    if (untracked) await this.run(sandboxId, dir, `clean -f -q -- ${shellQuote(path)}`);
    else await this.run(sandboxId, dir, `checkout -q HEAD -- ${shellQuote(path)}`);
  }

  async commit(
    sandboxId: string,
    dir: string,
    message: string,
    options: { all?: boolean } = {},
  ): Promise<string> {
    if (!message.trim()) throw new GitError("Write a commit message first.");
    if (options.all) await this.stage(sandboxId, dir);
    const result = await this.run(sandboxId, dir, `commit -q -m ${shellQuote(message.trim())}`, {
      allowFail: true,
    });
    if (result.exitCode !== 0) {
      const text = `${result.stdout}\n${result.stderr}`;
      if (/nothing to commit|no changes added/.test(text))
        throw new GitError("There's nothing staged to commit.");
      if (/Please tell me who you are|empty ident/.test(text)) {
        throw new GitError(
          "git doesn't know who you are in this sandbox. Set an author in the Git plugin's settings.",
        );
      }
      throw new GitError(text.trim().split("\n").slice(-6).join("\n"));
    }
    return (await this.run(sandboxId, dir, "rev-parse --short HEAD")).stdout.trim();
  }

  /** Pushes the current branch, setting its upstream on the first push. */
  async push(sandboxId: string, dir: string): Promise<string> {
    const status = await this.statusOf(sandboxId, dir);
    if (!status.branch) throw new GitError("Check out a branch before pushing.");
    const args = status.upstream ? "push" : `push -u origin ${shellQuote(status.branch)}`;
    const result = await this.run(sandboxId, dir, args, { timeoutSeconds: 120 });
    return (result.stderr || result.stdout).trim();
  }

  async pull(sandboxId: string, dir: string): Promise<string> {
    const result = await this.run(sandboxId, dir, "pull --ff-only", { timeoutSeconds: 120 });
    return (result.stdout || result.stderr).trim();
  }

  async checkout(
    sandboxId: string,
    dir: string,
    branch: string,
    options: { create?: boolean; from?: string } = {},
  ): Promise<void> {
    const name = checkBranchName(branch);
    if (options.create) {
      const from = options.from ? ` ${shellQuote(checkBranchName(options.from))}` : "";
      await this.run(sandboxId, dir, `switch -q -c ${shellQuote(name)}${from}`);
    } else {
      await this.run(sandboxId, dir, `switch -q ${shellQuote(name)}`);
    }
  }

  /** Deletes a merged branch; git refuses one with unmerged commits. */
  async deleteBranch(sandboxId: string, dir: string, branch: string): Promise<void> {
    await this.run(sandboxId, dir, `branch -d ${shellQuote(checkBranchName(branch))}`);
  }

  async addWorktree(sandboxId: string, dir: string, path: string, branch: string): Promise<void> {
    if (!path.startsWith("/")) throw new GitError("The worktree's path must be absolute.");
    await this.run(
      sandboxId,
      dir,
      `worktree add -q -b ${shellQuote(checkBranchName(branch))} ${shellQuote(path)}`,
    );
  }

  /** Removes a worktree; git refuses one with uncommitted changes. */
  async removeWorktree(sandboxId: string, dir: string, path: string): Promise<void> {
    await this.run(sandboxId, dir, `worktree remove ${shellQuote(path)}`);
  }
}
