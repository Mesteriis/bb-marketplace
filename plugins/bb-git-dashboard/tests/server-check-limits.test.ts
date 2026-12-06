import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { validateWorktree } from "../src/adapters/bb/local-git.ts";
import { lsRemoteHeads, serverCheck } from "../src/adapters/bb/server-check-git.ts";

let base: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], {cwd, encoding: "utf8", input: undefined, env: {...process.env, GIT_CONFIG_GLOBAL: "/dev/null"}});
beforeEach(() => { base = realpathSync(mkdtempSync(join(tmpdir(), "server-check-limits-"))); });
afterEach(() => rmSync(base, {recursive: true, force: true}));

test("a local branch name longer than 250 characters reads as no branch: the check goes on, silent", async () => {
  git(base, "init", "-q", "-b", "main", "app");
  const app = join(base, "app");
  git(app, "commit", "-q", "--allow-empty", "-m", "first");
  git(app, "remote", "add", "origin", "https://git.example.org/o/r");
  const long = Array.from({length: 30}, () => "aaaaaaaaa").join("/");
  assert.equal(long.length, 299);
  git(app, "checkout", "-q", "-b", long);
  const answer = await serverCheck({validate: () => validateWorktree(app), hosts: ["git.example.org"], https: [], network: false});
  assert.deepEqual(answer, {branch: null, localSha: null, heads: null});
  git(app, "checkout", "-q", "main");
  assert.equal((await serverCheck({validate: () => validateWorktree(app), hosts: ["git.example.org"], https: [], network: false})).branch, "main");
});

test("a server with tens of thousands of branches gives its first 5000, not a failed check", async () => {
  git(base, "init", "-q", "--bare", "-b", "main", "server.git");
  const server = join(base, "server.git");
  const sha = execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", "commit-tree", "-m", "x", "4b825dc642cb6eb9a060e54bf8d69288fbee4904"], {cwd: server, encoding: "utf8"}).trim();
  let lines = "";
  for (let index = 0; index < 50_000; index++) lines += `create refs/heads/branch-with-a-rather-long-name-to-fill-the-answer-${String(index).padStart(6, "0")} ${sha}\n`;
  execFileSync("git", ["update-ref", "--stdin"], {cwd: server, input: lines});
  const heads = await lsRemoteHeads(server, undefined);
  assert.equal(Object.keys(heads).length, 5000);
  assert.equal(heads["branch-with-a-rather-long-name-to-fill-the-answer-000000"], sha);
});
