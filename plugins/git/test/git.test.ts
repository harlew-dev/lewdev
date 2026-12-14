import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DiffView, ListView, StackView } from "@lewdev/plugin-api";
import { createTestContext } from "@lewdev/plugin-api/testing";

import {
  checkBranchName,
  Git,
  parseBranches,
  parseDiff,
  parseStatus,
  parseWorktrees,
} from "../src/git.js";
import plugin from "../src/index.js";

/**
 * These tests stand in for a (Linux) sandbox by running git through bash here,
 * so they need git and a Unix host.
 */
const gitAvailable =
  process.platform !== "win32" &&
  Bun.spawnSync(["git", "--version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

let root = "";
beforeEach(async () => {
  // Real path: on macOS the temp dir is under /var, a link to /private/var, and git reports the latter.
  root = await realpath(await mkdtemp(join(tmpdir(), "lewdev-git-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A context whose sandbox runs commands here, with git configured only through the plugin. */
function local() {
  const t = createTestContext();
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    // Without this git invents an author from the hostname on some systems
    // (macOS), and the test needs it to have none until the plugin sets one.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "user.useConfigOnly",
    GIT_CONFIG_VALUE_0: "true",
  };
  t.sandboxState("sbx_1").execAnswers.push((command) => {
    const result = Bun.spawnSync(["bash", "-c", command], { env, stdout: "pipe", stderr: "pipe" });
    return {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      exitCode: result.exitCode,
      timedOut: false,
    };
  });
  const sh = (command: string) => Bun.spawnSync(["bash", "-c", command], { env, cwd: root });
  return { t, git: new Git(t.ctx), sh };
}

test("parsers: status with renames and tracking, diffs, branches, worktrees, branch names", () => {
  const status = parseStatus(
    [
      "## main...origin/main [ahead 2, behind 1]",
      "R  new.ts",
      "old.ts",
      " M changed.ts",
      "MM both.ts",
      "?? fresh.ts",
      "UU clash.ts",
      "",
    ].join("\0"),
  );
  expect(status).toMatchObject({ branch: "main", upstream: "origin/main", ahead: 2, behind: 1 });
  expect(status.staged.map((e) => e.path)).toEqual(["new.ts", "both.ts"]);
  expect(status.staged[0]?.from).toBe("old.ts");
  expect(status.unstaged.map((e) => e.path)).toEqual(["changed.ts", "both.ts"]);
  expect(status.untracked.map((e) => e.path)).toEqual(["fresh.ts"]);
  expect(status.conflicted.map((e) => e.path)).toEqual(["clash.ts"]);
  expect(parseStatus("## No commits yet on main\0").branch).toBe("main");
  expect(parseStatus("## HEAD (no branch)\0").branch).toBeNull();

  const files = parseDiff(
    "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-z\n",
  );
  expect(files.map((f) => f.path)).toEqual(["a.ts", "gone.ts"]);
  expect(files[0]?.patch).toContain("+y");

  expect(
    parseBranches(
      "*\x1frefs/heads/main\x1fmain\x1forigin/main\x1f[ahead 1]\x1fFirst\x1f2 days ago\n \x1frefs/remotes/origin/HEAD\x1forigin/HEAD\x1f\x1f\x1f\x1f\n",
    ),
  ).toEqual([
    {
      name: "main",
      remote: false,
      current: true,
      upstream: "origin/main",
      track: "[ahead 1]",
      subject: "First",
      when: "2 days ago",
    },
  ]);
  expect(
    parseWorktrees(
      "worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /r2\nHEAD def\ndetached\nlocked\n",
    ),
  ).toEqual([
    { path: "/r", head: "abc", branch: "main", main: true, locked: false },
    { path: "/r2", head: "def", branch: null, main: false, locked: true },
  ]);
  expect(checkBranchName(" feature/x ")).toBe("feature/x");
  for (const bad of ["-x", "a..b", "a b", "x.lock", "a~1", ""])
    expect(() => checkBranchName(bad)).toThrow("valid branch name");
});

test.skipIf(!gitAvailable)(
  "a repository end to end: status, stage, commit, diff, history, branches, push, worktrees",
  async () => {
    const { t, git, sh } = local();
    const repo = join(root, "app");
    const remote = join(root, "remote.git");
    sh(
      `git init -q -b main ${repo} && git init -q --bare -b main ${remote} && git -C ${repo} remote add origin ${remote}`,
    );
    await writeFile(join(repo, "README.md"), "hello\n");

    expect(await git.repositories("sbx_1", root)).toEqual([repo]);
    let status = await git.statusOf("sbx_1", repo);
    expect(status.branch).toBe("main");
    expect(status.untracked.map((e) => e.path)).toEqual(["README.md"]);

    // No author anywhere: git's complaint becomes advice, then the setting fixes it.
    await expect(git.commit("sbx_1", repo, "First", { all: true })).rejects.toThrow(
      "Set an author",
    );
    t.settings.authorName = "Sam O'Neil";
    t.settings.authorEmail = "sam@example.com";
    const sha = await git.commit("sbx_1", repo, "First", { all: true });
    expect(sha).toMatch(/^[0-9a-f]{7,}$/);
    await expect(git.commit("sbx_1", repo, "Again")).rejects.toThrow("nothing staged");

    await writeFile(join(repo, "README.md"), "hello\nworld\n");
    const diff = await git.diffFiles("sbx_1", repo);
    expect(diff.map((f) => f.path)).toEqual(["README.md"]);
    expect(diff[0]?.patch).toContain("+world");
    await git.stage("sbx_1", repo, "README.md");
    expect((await git.diffFiles("sbx_1", repo, { staged: true }))[0]?.path).toBe("README.md");
    await git.unstage("sbx_1", repo, "README.md");
    await git.discard("sbx_1", repo, "README.md", false);
    expect(await readFile(join(repo, "README.md"), "utf8")).toBe("hello\n");
    await writeFile(join(repo, "scratch.txt"), "tmp");
    await git.discard("sbx_1", repo, "scratch.txt", true);
    await expect(stat(join(repo, "scratch.txt"))).rejects.toThrow();

    const log = await git.log("sbx_1", repo);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ subject: "First", author: "Sam O'Neil" });
    const shown = await git.show("sbx_1", repo, log[0]?.sha ?? "");
    expect(shown.files.map((f) => f.path)).toEqual(["README.md"]);

    // The first push sets the upstream.
    await git.push("sbx_1", repo);
    status = await git.statusOf("sbx_1", repo);
    expect(status).toMatchObject({ upstream: "origin/main", ahead: 0 });
    expect(await git.status("sbx_1", repo)).toEqual({ branch: "main", changed: 0 });

    await git.checkout("sbx_1", repo, "feature/x", { create: true });
    expect((await git.statusOf("sbx_1", repo)).branch).toBe("feature/x");
    await git.checkout("sbx_1", repo, "main");
    const branches = await git.branches("sbx_1", repo);
    expect(
      branches
        .filter((b) => !b.remote)
        .map((b) => b.name)
        .sort(),
    ).toEqual(["feature/x", "main"]);
    expect(branches.find((b) => b.remote)?.name).toBe("origin/main");
    await git.deleteBranch("sbx_1", repo, "feature/x");

    const tree = join(root, "app-fix");
    await git.addWorktree("sbx_1", repo, tree, "fix/1");
    expect((await git.worktrees("sbx_1", repo)).map((w) => [w.path, w.branch])).toEqual([
      [repo, "main"],
      [tree, "fix/1"],
    ]);
    await git.removeWorktree("sbx_1", repo, tree);
    expect(await git.worktrees("sbx_1", repo)).toHaveLength(1);
    await expect(git.run("sbx_1", "relative", "status")).rejects.toThrow("absolute");
  },
);

test.skipIf(!gitAvailable)(
  "the Git tab: picks the only repository, lists changes, and its actions work",
  async () => {
    const { t, sh } = local();
    const repo = join(root, "app");
    sh(`git init -q -b main ${repo}`);
    await writeFile(join(repo, "a.txt"), "a\n");
    const views = plugin.views ?? [];
    const tab = views.find((v) => v.id === "git");
    if (!tab) throw new Error("no git tab");
    // Repositories are searched for under /root; this test's sandbox is the machine, so open the path directly.
    const state = { dir: repo, choosing: false };
    const stack = (await tab.render(t.ctx, state as never, { sandboxId: "sbx_1" })) as StackView;
    expect(stack.type).toBe("stack");
    const files = stack.children[1] as ListView;
    expect(files.sections?.map((s) => s.title)).toEqual(["Untracked"]);
    const stage = files.sections?.[0]?.items[0]?.actions?.find((a) => a.id === "stage");
    expect(stage?.args).toEqual({ path: "a.txt", dir: repo });
    await tab.onAction?.stage?.(t.ctx, state as never, stage?.args ?? {}, { sandboxId: "sbx_1" });
    const after = (await tab.render(t.ctx, state as never, { sandboxId: "sbx_1" })) as StackView;
    expect((after.children[1] as ListView).sections?.map((s) => s.title)).toEqual(["Staged"]);

    const diff = views.find((v) => v.id === "diff");
    const view = (await diff?.render(t.ctx, undefined as never, {
      sandboxId: "sbx_1",
      dir: repo,
      staged: "1",
    })) as DiffView;
    expect(view.files.map((f) => f.path)).toEqual(["a.txt"]);

    // A path that isn't a repository shows git's message instead of failing.
    const broken = (await tab.render(t.ctx, { dir: root, choosing: false } as never, {
      sandboxId: "sbx_1",
    })) as { type: string; tone: string };
    expect(broken).toMatchObject({ type: "message", tone: "error" });
  },
);
