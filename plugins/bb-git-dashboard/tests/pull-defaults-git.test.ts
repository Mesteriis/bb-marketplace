import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";

let parent: string, root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const write = (name: string, text: string) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
const commit = (message: string, name = "f" + Math.random().toString(36).slice(2) + ".txt") => { write(name, message); git("add", "-A"); git("commit", "-qm", message); };
const defaults = async (forge: "github" | "gitlab" | "gitea" | "azure" = "github", base = "main") => {
  const { localGit } = await import("../src/adapters/bb/local-git.ts");
  return (await localGit(root, { kind: "pullDefaults", forge, base })).defaults!;
};

beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "pull-defaults-test-")));
  root = join(parent, "work");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  commit("Initial");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("one commit above the base gives its subject as the title and no template means the commit list", async () => {
  git("switch", "-qc", "feature/login-page");
  commit("Add the login page");
  const result = await defaults();
  assert.deepEqual([result.title, result.body, result.template, result.basis], ["Add the login page", "- Add the login page", null, { title: "commit", body: "commits", base: "main", commits: 1, moreCloses: 0 }]);
});

test("several commits give the branch title, the list oldest first with bodies, and issue numbers from the branch and the messages", async () => {
  git("switch", "-qc", "feature/17-search-box-thr_abcdefghij");
  commit("Add search box");
  write("g.txt", "g"); git("add", "-A"); git("commit", "-qm", "Debounce input", "-m", "Waits 200 ms.\n\nFixes #23");
  const result = await defaults();
  assert.equal(result.title, "Search box");
  assert.equal(result.body, "- Add search box\n- Debounce input\n  Waits 200 ms.\n\n  Fixes #23\n\nCloses #17");
  assert.deepEqual(result.closes, [{ number: 17, source: "branch" }, { number: 23, source: "commit" }]);
  assert.equal(result.basis.commits, 2);
});

test("commits are counted above the remote base when there is one, not above the local branch", async () => {
  const origin = git("rev-parse", "main");
  commit("Local only");
  git("update-ref", "refs/remotes/origin/main", origin);
  git("switch", "-qc", "work");
  commit("On the branch");
  const result = await defaults();
  assert.equal(result.basis.commits, 2);
  assert.equal(result.basis.base, "origin/main");
});

test("a template is read from the base, not from the branch", async () => {
  write("pull_request_template.md", "## Summary\n");
  git("add", "-A"); git("commit", "-qm", "Template");
  git("switch", "-qc", "work");
  git("rm", "-q", "pull_request_template.md"); git("commit", "-qm", "Drop template");
  const result = await defaults();
  assert.deepEqual([result.template, result.body, result.basis.body], ["pull_request_template.md", "## Summary", "template"]);
});

test("without the base here the template comes from HEAD and commits are not counted", async () => {
  git("switch", "-qc", "work");
  write(".github/pull_request_template.md", "From HEAD\n");
  git("add", "-A"); git("commit", "-qm", "T");
  const result = await defaults("github", "develop");
  assert.deepEqual([result.template, result.basis.base, result.basis.commits, result.title], [".github/pull_request_template.md", null, 0, "Work"]);
});

test("each forge reads its own template paths and no others", async () => {
  for (const [forge, path] of [["github", "docs/pull_request_template.md"], ["gitlab", ".gitlab/merge_request_templates/Default.md"],
    ["gitea", ".gitea/pull_request_template.md"], ["azure", ".vsts/pull_request_template.md"]] as const) {
    write(path, forge + " text\n");
  }
  git("add", "-A"); git("commit", "-qm", "Templates");
  git("switch", "-qc", "work");
  assert.deepEqual((await defaults("github")).template, "docs/pull_request_template.md");
  assert.deepEqual((await defaults("gitlab")).template, ".gitlab/merge_request_templates/Default.md");
  assert.deepEqual((await defaults("gitea")).template, ".gitea/pull_request_template.md");
  assert.deepEqual((await defaults("azure")).template, ".vsts/pull_request_template.md");
  assert.equal((await defaults("azure")).body, "azure text");
});

test("a directory of templates gives the first by name and lists the others", async () => {
  write(".github/PULL_REQUEST_TEMPLATE/feature.md", "Feature\n");
  write(".github/PULL_REQUEST_TEMPLATE/bug.md", "Bug\n");
  write(".github/PULL_REQUEST_TEMPLATE/notes.txt", "Notes\n");
  git("add", "-A"); git("commit", "-qm", "Templates");
  git("switch", "-qc", "work");
  const result = await defaults();
  assert.deepEqual([result.template, result.otherTemplates, result.body], [".github/PULL_REQUEST_TEMPLATE/bug.md", [".github/PULL_REQUEST_TEMPLATE/feature.md"], "Bug"]);
});

test("a template over 64 KiB is not read", async () => {
  write("pull_request_template.md", "x".repeat(64 * 1024 + 1));
  git("add", "-A"); git("commit", "-qm", "Big template");
  git("switch", "-qc", "work");
  commit("One");
  const result = await defaults();
  assert.deepEqual([result.template, result.basis.body], [null, "commits"]);
});

test("Azure gets no closing lines but the numbers are still reported", async () => {
  git("switch", "-qc", "5-thing");
  commit("One"); commit("Two");
  const result = await defaults("azure");
  assert.deepEqual([result.body.includes("Closes"), result.closing, result.closes], [false, "none", [{ number: 5, source: "branch" }]]);
});

test("the read is local to the repository and allowed to an agent with read permission", () => {
  const action = gitAction.parse({ kind: "pullDefaults", forge: "gitlab", base: "main" });
  assert.equal(agentAllows(action, "read"), true);
  assert.equal(agentAllows(action, "none"), false);
  assert.equal(gitAction.safeParse({ kind: "pullDefaults", forge: "svn", base: "main" }).success, false);
  assert.equal(gitAction.safeParse({ kind: "pullDefaults", forge: "github", base: "--upload-pack=x" }).success, false);
});

test("a template that is a symbolic link is not read as the text of the link", async () => {
  write("target.txt", "linked text\n");
  symlinkSync("target.txt", join(root, "pull_request_template.md"));
  git("add", "-A"); git("commit", "-qm", "Link as template");
  git("switch", "-qc", "work");
  commit("One");
  const result = await defaults();
  assert.deepEqual([result.template, result.basis.body, result.body.includes("target.txt")], [null, "commits", false]);
});

test("a real template next to a symbolic link one is the one used, and the link is not listed", async () => {
  write("target.txt", "linked text\n");
  symlinkSync("target.txt", join(root, "pull_request_template.md"));
  write("docs/pull_request_template.md", "real\n");
  git("add", "-A"); git("commit", "-qm", "Templates");
  git("switch", "-qc", "work");
  const result = await defaults();
  assert.deepEqual([result.template, result.otherTemplates, result.body], ["docs/pull_request_template.md", [], "real"]);
});

test("a branch of 600 commits lists from its first commit, and finds an issue closed in an old one", async () => {
  git("switch", "-qc", "work");
  const parent = git("rev-parse", "main");
  let stream = "";
  for (let index = 1; index <= 600; index++) {
    const message = index === 10 ? "c10\n\nCloses #77" : "c" + index;
    stream += "commit refs/heads/work\ncommitter F <f@example.invalid> " + (1_700_000_000 + index) + " +0000\ndata " + Buffer.byteLength(message) + "\n" + message + "\n"
      + (index === 1 ? "from " + parent + "\n" : "") + "M 100644 inline f.txt\ndata " + String(index).length + "\n" + index + "\n\n";
  }
  execFileSync("git", ["fast-import", "--quiet"], { cwd: root, input: stream });
  git("reset", "-q", "--hard", "work");
  const result = await defaults();
  const lines = result.body.split("\n");
  assert.deepEqual([result.basis.commits, lines.length, lines[0], lines[1], lines[9], lines[10], lines[11], lines.at(-2), lines.at(-1)],
    [600, 32, "- c1", "- c2", "- c10", "  Closes #77", "- c11", "- c30", "…and 570 more"]);
  assert.deepEqual(result.closes, [{ number: 77, source: "commit" }]);
  assert.equal(result.title, "Work");
});
