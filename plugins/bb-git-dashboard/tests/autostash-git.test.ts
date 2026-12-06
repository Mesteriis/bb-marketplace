import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";
import { localGit } from "../src/adapters/bb/local-git.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root, encoding: "utf8"});
const rev = (name: string) => git("rev-parse", name).trim();
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const read = (name: string) => readFileSync(join(root, name), "utf8");
const stashes = () => git("stash", "list", "--format=%H").split("\n").filter(Boolean);

// main: a.txt, b.txt. other: b.txt changed, u.txt tracked, i.txt tracked (ignored on main), a third file for the invariant.
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "autostash-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\ntwo\n");
  write("b.txt", "bee\n");
  write(".gitignore", "i.txt\n");
  git("add", "."); git("commit", "-qm", "base");
  git("switch", "-q", "-c", "other");
  write("b.txt", "bee changed on other\n");
  write("u.txt", "tracked on other\n");
  git("add", "u.txt", "b.txt"); git("add", "-f", "--", "b.txt");
  write("i.txt", "tracked on other, ignored on main\n");
  git("add", "-f", "i.txt");
  git("commit", "-qm", "other work");
  git("switch", "-q", "main");
});
afterEach(() => rmSync(root, {recursive: true, force: true}));

test("a switch with autostash is in the contract, and no agent may run one", () => {
  assert.equal(gitAction.safeParse({kind: "switch", branch: "other", autostash: true}).success, true);
  assert.equal(gitAction.safeParse({kind: "switch", branch: "other", autostash: "yes"}).success, false);
  assert.equal(agentAllows({kind: "switch", branch: "other", autostash: true}, "write"), false);
});

test("without autostash a dirty tree is still refused", async () => {
  write("a.txt", "dirty\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other"}), {message: "DIRTY_WORKTREE"});
  assert.equal(read("a.txt"), "dirty\n");
  assert.equal(rev("HEAD"), rev("main"));
});

test("tracked changes are carried over and the stash is gone", async () => {
  write("a.txt", "one\ntwo\nmine\n");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.branch, "other");
  assert.deepEqual(done.autostash, {outcome: "carried", stash: null, conflicts: []});
  assert.equal(read("a.txt"), "one\ntwo\nmine\n");
  assert.deepEqual(stashes(), []);
});

test("a change that conflicts on the way back stays in the stash, named by its hash", async () => {
  write("b.txt", "bee mine\n");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.branch, "other");
  const [kept] = stashes();
  assert.equal(done.autostash?.outcome, "kept");
  assert.equal(done.autostash?.stash, kept);
  assert.deepEqual(done.autostash?.conflicts, ["b.txt"]);
  assert.match(git("log", "-1", "--format=%s", kept!), /git-dashboard autostash: main → other/);
  assert.equal(git("show", kept + ":b.txt"), "bee mine\n");
  assert.deepEqual(done.stashOutcome, {applied: false, kept: true, conflicts: ["b.txt"]});
});

test("when Git refuses the switch the carried changes are put back and nothing is lost", async () => {
  // b.txt is marked skip-worktree and edited: a stash leaves it, and the switch (which changes b.txt) is refused.
  git("update-index", "--skip-worktree", "b.txt");
  write("b.txt", "bee hidden edit\n");
  write("a.txt", "one\ntwo\nmine\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "SWITCH_BLOCKED"});
  assert.equal(git("branch", "--show-current").trim(), "main");
  assert.equal(read("a.txt"), "one\ntwo\nmine\n");
  assert.equal(read("b.txt"), "bee hidden edit\n");
  assert.deepEqual(stashes(), []);
});

test("an untracked or an ignored file where the target writes is refused before anything is stashed", async () => {
  write("a.txt", "one\ntwo\nmine\n");
  write("u.txt", "mine, untracked\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(read("u.txt"), "mine, untracked\n");
  assert.equal(read("a.txt"), "one\ntwo\nmine\n");
  rmSync(join(root, "u.txt"));
  write("i.txt", "mine, ignored\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(read("i.txt"), "mine, ignored\n");
  assert.deepEqual(stashes(), []);
  assert.equal(git("branch", "--show-current").trim(), "main");
});

test("a file removed from the index with an untracked file in its place is not overwritten by the stash", async () => {
  git("rm", "-q", "a.txt");
  write("a.txt", "MINE untracked\n");
  write("b.txt", "bee mine\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(read("a.txt"), "MINE untracked\n");
  assert.deepEqual(stashes(), []);
  // The same hole was in the plain stash: it resets the tree to HEAD, which writes a.txt back over the untracked one.
  for (const mode of ["all", "staged", "untracked"] as const) {
    await assert.rejects(localGit(root, {kind: "stashSave", mode}), {message: "UNTRACKED_IN_THE_WAY"}, mode);
    assert.equal(read("a.txt"), "MINE untracked\n", mode);
  }
  assert.deepEqual(stashes(), []);
});

test("with only untracked files there is nothing to carry and the switch goes on", async () => {
  write("new.txt", "fresh\n");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.branch, "other");
  assert.deepEqual(done.autostash, {outcome: "none", stash: null, conflicts: []});
  assert.equal(read("new.txt"), "fresh\n");
});

test("a conflict state or a merge in progress is refused", async () => {
  write("a.txt", "one\ntwo\nmine\n");
  git("add", "a.txt");
  git("update-ref", "refs/heads/m2", "other");
  writeFileSync(join(git("rev-parse", "--absolute-git-dir").trim(), "MERGE_HEAD"), rev("other") + "\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "m2", autostash: true}), {message: "GIT_SEQUENCE_ACTIVE"});
  assert.deepEqual(stashes(), []);
});

// The invariant: whatever the call does, the work is not lost. Tracked edits carry a marker that must end up in the tree or in a
// stash entry; untracked and ignored files must stay as they are. The generator is fixed (seeded), so a failure is a case to replay.
function generator(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
for (let seed = 1; seed <= 14; seed++) {
  test("invariant: autostash switch loses neither tracked edits nor untracked or ignored files (seed " + seed + ")", async () => {
    const random = generator(seed * 7919);
    const pick = () => random() < 0.5;
    const markers: string[] = [], kept: Record<string, string> = {};
    // Tracked edits: a.txt always; b.txt (which the target changes) half of the time; a staged one; a deletion with a file put back.
    write("a.txt", "one\ntwo\nMARK-a\n"); markers.push("MARK-a");
    if (pick()) { write("b.txt", "bee MARK-b\n"); markers.push("MARK-b"); }
    if (pick()) git("add", "a.txt");
    if (pick()) { git("rm", "-q", "--cached", "--", "b.txt"); write("b.txt", "bee untracked MARK-bu\n"); kept["b.txt"] = "bee untracked MARK-bu\n"; }
    // Files that are not tracked: some of them where the target writes, some elsewhere.
    if (pick()) kept["u.txt"] = "untracked MARK-u\n";
    if (pick()) kept["i.txt"] = "ignored MARK-i\n";
    if (pick()) { mkdirSync(join(root, "d")); kept["d/x.txt"] = "untracked deep MARK-d\n"; }
    for (const [name, text] of Object.entries(kept)) write(name, text);
    let refused = false;
    try { await localGit(root, {kind: "switch", branch: "other", autostash: true}); } catch { refused = true; }
    for (const [name, text] of Object.entries(kept)) {
      // A file the target also tracks may legitimately be replaced only when the call went through without refusing: it never does.
      assert.ok(existsSync(join(root, name)) && read(name) === text, name + " lost (seed " + seed + ", refused " + refused + ")");
    }
    let held = "";
    for (const entry of stashes()) held += git("show", "--format=", "-p", entry) + git("ls-tree", "-r", "--name-only", entry);
    const everything = (name: string) => existsSync(join(root, name)) ? read(name) : "";
    held += everything("a.txt") + everything("b.txt");
    for (const marker of markers) assert.ok(held.includes(marker), marker + " lost (seed " + seed + ", refused " + refused + ")");
  });
}
