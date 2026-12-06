import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { autoFetchCopy, configHash, fetchByUrl, type AutoFetchInput } from "../src/adapters/bb/auto-fetch-git.ts";
import { gitRunner } from "../src/adapters/bb/git-process.ts";
import { validateWorktree } from "../src/adapters/bb/local-git.ts";

let base: string;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "protocol.file.allow=always", ...args], {cwd, encoding: "utf8"});
const dir = (name: string) => join(base, name);
const HOSTS = ["git.example.invalid"];
const SSH = "git@git.example.invalid:o/r.git";
const app = () => dir("projects/app");

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "auto-fetch-git-")));
  mkdirSync(dir("projects"));
  git(base, "init", "-q", "--bare", "-b", "main", "upstream.git");
  git(base, "clone", "-q", "upstream.git", "seed");
  writeFileSync(join(dir("seed"), "a"), "a\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "first"); git(dir("seed"), "push", "-q", "origin", "main");
  git(dir("projects"), "clone", "-q", dir("upstream.git"), "app");
  git(app(), "remote", "set-url", "origin", SSH);
});
afterEach(() => rmSync(base, {recursive: true, force: true}));
const advance = () => { writeFileSync(join(dir("seed"), "n" + Math.random()), "n\n"); git(dir("seed"), "add", "."); git(dir("seed"), "commit", "-qm", "n"); git(dir("seed"), "push", "-q", "origin", "main"); };

/** The copy fetched from the local bare repository while its configured address is a plain ssh one on a made-up host. */
function input(root = app(), over: Partial<AutoFetchInput> = {}, ran: string[] = []): AutoFetchInput {
  return {folder: join(base, "projects"), root, validate: () => validateWorktree(root), https: null, hosts: HOSTS,
    test: {run: async project => { ran.push(project); await fetchByUrl(project, dir("upstream.git"), undefined); }}, ...over};
}
const code = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);

test("a copy with the standard setting is fetched; the remote-tracking branches move, the local branch and the work tree do not", async () => {
  const ran: string[] = [];
  const head = git(app(), "rev-parse", "HEAD");
  advance();
  assert.equal(await autoFetchCopy(input(app(), {}, ran)), app());
  assert.deepEqual(ran, [app()]);
  assert.equal(git(app(), "rev-parse", "HEAD"), head);
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
});

test("a configured refspec that writes local branches makes the copy unsuitable, and even a fetch that ignores that check leaves local branches alone", async () => {
  git(app(), "branch", "side");
  const side0 = git(app(), "rev-parse", "side");
  git(app(), "config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  const ran: string[] = [];
  advance();
  assert.equal(await code(autoFetchCopy(input(app(), {}, ran))), "UNSUITABLE_FETCH_REFSPEC");
  assert.deepEqual(ran, []);
  // second layer: the fetch itself writes only refs/remotes/origin/*. Precondition shown on a copy: the plain fetch by the remote's name,
  // with the same explicit refspec, does apply the configured refspec and rewrites a local branch.
  git(app(), "config", "remote.origin.url", dir("upstream.git"));
  git(dir("seed"), "push", "-q", "-f", "origin", "main:refs/heads/side");
  execFileSync("cp", ["-R", app(), dir("naive")]);
  git(dir("naive"), "checkout", "-q", "--detach");
  git(dir("naive"), "fetch", "--no-tags", "origin", "+refs/heads/*:refs/remotes/origin/*");
  assert.notEqual(git(dir("naive"), "rev-parse", "side"), side0);
  const main = git(app(), "rev-parse", "main"), side = git(app(), "rev-parse", "side");
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  assert.equal(git(app(), "rev-parse", "main"), main);
  assert.equal(git(app(), "rev-parse", "side"), side);
  assert.equal(git(app(), "for-each-ref", "--format=%(refname)", "refs/heads").trim().split("\n").sort().join(), "refs/heads/main,refs/heads/side");
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
  for (const other of [["+refs/heads/*:refs/remotes/origin/*", "+refs/pull/*:refs/pull/*"], ["+refs/heads/*:refs/remotes/upstream/*"]]) {
    git(app(), "config", "--unset-all", "remote.origin.fetch");
    for (const spec of other) git(app(), "config", "--add", "remote.origin.fetch", spec);
    assert.equal(await code(autoFetchCopy(input())), "UNSUITABLE_FETCH_REFSPEC", other.join());
  }
});

test("--prune with the address removes only what the refspec maps: other remotes' branches stay, deleted branches go, behind still counts", async () => {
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

test("a Git folder outside the projects folder, by a .git file or a link, makes the copy unsuitable and writes nothing there", async () => {
  git(base, "clone", "-q", dir("upstream.git"), "outside");
  const outside = join(dir("outside"), ".git");
  const before = git(dir("outside"), "for-each-ref");
  mkdirSync(dir("projects/viafile")); writeFileSync(join(dir("projects/viafile"), ".git"), "gitdir: " + outside + "\n");
  mkdirSync(dir("projects/vialink")); symlinkSync(outside, join(dir("projects/vialink"), ".git"));
  const ran: string[] = [];
  for (const name of ["viafile", "vialink"]) assert.equal(await code(autoFetchCopy(input(dir("projects/" + name), {}, ran))), "UNSUITABLE_GITDIR", name);
  assert.deepEqual(ran, []);
  assert.equal(git(dir("outside"), "for-each-ref"), before);
});

test("a copy that borrows objects (alternates) is unsuitable; an empty alternates file is not", async () => {
  mkdirSync(join(app(), ".git/objects/info"), {recursive: true});
  const file = join(app(), ".git/objects/info/alternates");
  writeFileSync(file, dir("seed") + "/.git/objects\n");
  assert.equal(await code(autoFetchCopy(input())), "UNSUITABLE_ALTERNATES");
  writeFileSync(file, "");
  assert.equal(await code(autoFetchCopy(input())), "ok");
});

test("an origin that is not an https or ssh address of an account's host is unsuitable: wrong host, backslash trick, helpers, local paths, odd characters, two urls", async () => {
  const bad = ["https://git.example.invalid\\@evil.example/o/r", "ext::" + dir("payload.sh"), "fd::3", "https://other.example/o/r", dir("upstream.git"), "file://" + dir("upstream.git"),
    "git@git.example.invalid:o/r with space", "git@evil.example:o/r", "-oProxyCommand=x@git.example.invalid:o/r", "https://user:pw@git.example.invalid/o/r"];
  const ran: string[] = [];
  for (const url of bad) {
    git(app(), "config", "remote.origin.url", url);
    assert.equal(await code(autoFetchCopy(input(app(), {https: {username: "u"}}, ran))), "UNSUITABLE_REMOTE", url);
  }
  git(app(), "config", "remote.origin.url", SSH);
  git(app(), "config", "--add", "remote.origin.url", "git@git.example.invalid:o/other.git");
  assert.equal(await code(autoFetchCopy(input())), "UNSUITABLE_REMOTE");
  git(app(), "config", "--unset-all", "remote.origin.url"); git(app(), "config", "remote.origin.url", SSH);
  assert.equal(await code(autoFetchCopy(input(app(), {hosts: []}))), "UNSUITABLE_REMOTE");
  assert.deepEqual(ran, []);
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

test("a change of the copy's config made while the fetch runs is detected after it, and the result is dropped", async () => {
  const hash = await configHash(app());
  const edit = () => appendFileSync(join(app(), ".git/config"), "[core]\n\tabbrev = 9\n");
  assert.equal(await configHash(app()), hash);
  assert.equal(await code(autoFetchCopy(input(app(), {test: {run: async () => {}, beforeFetch: edit}}))), "UNSUITABLE_CONFIG_CHANGED");
  rmSync(app(), {recursive: true}); git(dir("projects"), "clone", "-q", dir("upstream.git"), "app"); git(app(), "remote", "set-url", "origin", SSH);
  assert.equal(await code(autoFetchCopy(input(app(), {test: {run: async () => {}, afterFetch: edit}}))), "UNSUITABLE_CONFIG_CHANGED");
  // between the safe-config check and the next step
  rmSync(app(), {recursive: true}); git(dir("projects"), "clone", "-q", dir("upstream.git"), "app"); git(app(), "remote", "set-url", "origin", SSH);
  assert.equal(await code(autoFetchCopy(input(app(), {validate: async () => { const path = await validateWorktree(app()); edit(); return path; }}))), "UNSUITABLE_CONFIG_CHANGED");
  // a change made right after the safe-config check and put back before the fetch ends is still seen
  rmSync(app(), {recursive: true}); git(dir("projects"), "clone", "-q", dir("upstream.git"), "app"); git(app(), "remote", "set-url", "origin", SSH);
  const original = (await import("node:fs")).readFileSync(join(app(), ".git/config"), "utf8");
  assert.equal(await code(autoFetchCopy(input(app(), {
    validate: async () => { const path = await validateWorktree(app()); edit(); return path; },
    test: {run: async () => {}, beforeFetch: () => writeFileSync(join(app(), ".git/config"), original)}}))), "UNSUITABLE_CONFIG_CHANGED");
  // a copy whose config only changes after the whole check passes again
  rmSync(app(), {recursive: true}); git(dir("projects"), "clone", "-q", dir("upstream.git"), "app"); git(app(), "remote", "set-url", "origin", SSH);
  assert.equal(await code(autoFetchCopy(input())), "ok");
});

test("the config hash covers a linked worktree's own config and the place of its Git folders", async () => {
  git(app(), "worktree", "add", "-q", dir("projects/linked"), "-b", "side");
  const linked = dir("projects/linked");
  const hash = await configHash(linked);
  appendFileSync(join(app(), ".git/config"), "[core]\n\tabbrev = 9\n");
  assert.notEqual(await configHash(linked), hash);
  assert.notEqual(await configHash(dir("projects/nothing")), hash);
});

test("the runner exists for the real fetch too: a real https-less fetch by address works with a local bare repository", async () => {
  advance();
  await fetchByUrl(app(), dir("upstream.git"), undefined);
  assert.equal(git(app(), "rev-list", "--count", "main..origin/main").trim(), "1");
  assert.ok(gitRunner);
});
