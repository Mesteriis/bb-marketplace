import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fetchByUrl } from "../src/adapters/bb/fetch-git.ts";

let base: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "protocol.file.allow=always", ...args], {cwd, encoding: "utf8"});
const dir = (name: string) => join(base, name);
const app = () => dir("projects/app");

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "fetch-by-url-")));
  mkdirSync(dir("projects"));
  git(base, "init", "-q", "--bare", "-b", "main", "upstream.git");
  git(base, "clone", "-q", "upstream.git", "seed");
  writeFileSync(join(dir("seed"), "a"), "a\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "first"); git(dir("seed"), "push", "-q", "origin", "main");
  git(dir("projects"), "clone", "-q", dir("upstream.git"), "app");
});
afterEach(() => rmSync(base, {recursive: true, force: true}));
const advance = () => { writeFileSync(join(dir("seed"), "n" + Math.random()), "n\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "n"); git(dir("seed"), "push", "-q", "origin", "main"); };

test("fetchByUrl moves the remote-tracking branches and leaves the local branch and the work tree alone", async () => {
  const head = git(app(), "rev-parse", "HEAD");
  writeFileSync(join(app(), "scratch"), "mine\n");
  advance();
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  assert.equal(git(app(), "rev-parse", "HEAD"), head);
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
  assert.equal(git(app(), "status", "--porcelain").trim(), "?? scratch");
});

test("a configured refspec that writes local branches is not applied by the fetch by address (the plain fetch by name would apply it)", async () => {
  git(app(), "branch", "side");
  const side0 = git(app(), "rev-parse", "side");
  git(app(), "config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  git(app(), "config", "remote.origin.url", dir("upstream.git"));
  advance();
  git(dir("seed"), "push", "-q", "-f", "origin", "main:refs/heads/side");
  // precondition, shown on a copy: the fetch by the remote's name with the same explicit refspec rewrites a local branch
  execFileSync("cp", ["-R", app(), dir("naive")]);
  git(dir("naive"), "checkout", "-q", "--detach");
  git(dir("naive"), "fetch", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*");
  assert.notEqual(git(dir("naive"), "rev-parse", "side"), side0);
  const main = git(app(), "rev-parse", "main");
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  assert.equal(git(app(), "rev-parse", "main"), main);
  assert.equal(git(app(), "rev-parse", "side"), side0);
  assert.equal(git(app(), "for-each-ref", "--format=%(refname)", "refs/heads").trim().split("\n").sort().join(), "refs/heads/main,refs/heads/side");
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
});

test("--prune with the address removes only what the refspec maps: other remotes' branches stay, deleted branches go, the count behind still works", async () => {
  git(dir("seed"), "push", "-q", "origin", "main:gone");
  git(app(), "remote", "add", "other", dir("upstream.git"));
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  git(app(), "fetch", "-q", "other");
  assert.ok(git(app(), "for-each-ref", "--format=%(refname)", "refs/remotes").includes("refs/remotes/origin/gone"));
  git(dir("seed"), "push", "-q", "origin", ":gone");
  advance();
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  const refs = git(app(), "for-each-ref", "--format=%(refname)", "refs/remotes").trim().split("\n");
  assert.equal(refs.includes("refs/remotes/origin/gone"), false);
  assert.equal(refs.includes("refs/remotes/other/gone"), true);
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
});

test("a remote helper address does not run a program even when the copy's own config allows the protocol", async () => {
  const marker = join(base, "ran-marker");
  writeFileSync(dir("payload.sh"), "#!/bin/sh\ntouch " + marker + "\n", {mode: 0o755});
  git(app(), "config", "protocol.ext.allow", "always");
  for (const transport of [{ssh: true}, {username: "u", helper: "osxkeychain"}] as const) {
    await assert.rejects(fetchByUrl(app(), "ext::" + dir("payload.sh"), transport));
    await assert.rejects(fetchByUrl(app(), "fd::3", transport));
  }
  assert.equal(existsSync(marker), false);
});
