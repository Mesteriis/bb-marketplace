import { execFileSync } from "node:child_process";
import { existsSync, statSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
  write("x.txt", "only on main\n");
  write(".gitignore", "i.txt\n");
  git("add", "."); git("commit", "-qm", "base");
  git("switch", "-q", "-c", "other");
  write("b.txt", "bee changed on other\n");
  write("u.txt", "tracked on other\n");
  git("add", "u.txt", "b.txt"); git("rm", "-q", "x.txt");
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

test("an edit of a file marked assume-unchanged is not overwritten by the stash: the switch and the stash refuse first", async () => {
  git("update-index", "--assume-unchanged", "b.txt");
  write("b.txt", "LOCAL\n");
  write("a.txt", "one\ntwo\nA2\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "RESET_BLOCKED"});
  assert.equal(read("b.txt"), "LOCAL\n");
  assert.equal(read("a.txt"), "one\ntwo\nA2\n");
  assert.deepEqual(stashes(), []);
  assert.equal(git("branch", "--show-current").trim(), "main");
  for (const mode of ["all", "untracked"] as const) {
    await assert.rejects(localGit(root, {kind: "stashSave", mode}), {message: "RESET_BLOCKED"}, mode);
    assert.equal(read("b.txt"), "LOCAL\n", mode);
    assert.equal(read("a.txt"), "one\ntwo\nA2\n", mode);
  }
  assert.deepEqual(stashes(), []);
});

test("an intent-to-add entry with an edit is refused with a clear code by the switch and the stash", async () => {
  write("n.txt", "new\n");
  git("add", "-N", "n.txt");
  write("n.txt", "new, edited\n");
  write("a.txt", "one\ntwo\nA2\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "RESET_BLOCKED"});
  for (const mode of ["all", "untracked"] as const) await assert.rejects(localGit(root, {kind: "stashSave", mode}), {message: "RESET_BLOCKED"}, mode);
  assert.equal(read("n.txt"), "new, edited\n");
  assert.equal(read("a.txt"), "one\ntwo\nA2\n");
  assert.deepEqual(stashes(), []);
});

test("control: the flag without an edit of the file is no reason to refuse", async () => {
  git("update-index", "--assume-unchanged", "b.txt");
  write("a.txt", "one\ntwo\nA2\n");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.autostash?.outcome, "carried");
  assert.equal(read("a.txt"), "one\ntwo\nA2\n");
  git("switch", "-q", "main");
  const saved = await localGit(root, {kind: "stashSave", mode: "all"});
  assert.equal(saved.stashes?.length, 1);
});

test("the staged version of a file comes back with the working one: index STAGED, working copy WORK", async () => {
  write("a.txt", "STAGED\n");
  git("add", "a.txt");
  write("a.txt", "WORK\n");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.autostash?.outcome, "carried");
  assert.equal(read("a.txt"), "WORK\n");
  assert.equal(git("show", ":a.txt"), "STAGED\n");
  assert.deepEqual(stashes(), []);
});

test("control: staged and working versions equal", async () => {
  write("a.txt", "SAME\n");
  git("add", "a.txt");
  const done = await localGit(root, {kind: "switch", branch: "other", autostash: true});
  assert.equal(done.autostash?.outcome, "carried");
  assert.equal(git("show", ":a.txt"), "SAME\n");
  assert.equal(read("a.txt"), "SAME\n");
});

test("an untracked directory where HEAD has a file the target lacks is refused before the stash would erase it", async () => {
  // x.txt is on main, not on other; its removal is staged and a directory of untracked files sits in its place. The target writes
  // nothing there, so only the check against HEAD sees that the stash's reset would put the file over the directory.
  git("rm", "-q", "x.txt");
  mkdirSync(join(root, "x.txt"));
  write("x.txt/p", "PRECIOUS\n");
  write("a.txt", "one\ntwo\nmine\n");
  await assert.rejects(localGit(root, {kind: "switch", branch: "other", autostash: true}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(read("x.txt/p"), "PRECIOUS\n");
  assert.equal(read("a.txt"), "one\ntwo\nmine\n");
  assert.deepEqual(stashes(), []);
  await assert.rejects(localGit(root, {kind: "stashSave", mode: "all"}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(read("x.txt/p"), "PRECIOUS\n");
});

// The invariant: whatever the call does, the work is not lost. Every edit carries a unique marker (<<M:name>>) that must end up in
// the tree, the index or a stash entry; untracked and ignored files stay as they are. Only the documented refusals are accepted.
function generator(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const refusals = new Set(["UNTRACKED_IN_THE_WAY", "RESET_BLOCKED"]);
for (let seed = 1; seed <= 16; seed++) {
  test("invariant: autostash switch loses no tracked edit, staged version, hidden edit, or untracked or ignored file (seed " + seed + ")", async () => {
    const random = generator(seed * 7919);
    const pick = () => random() < 0.5;
    const marks = (name: string) => "<<M:" + name + ">>";
    const markers: string[] = [], staged: string[] = [], kept: Record<string, string> = {};
    // a.txt is always edited; half of the time a different version is staged first.
    if (pick()) { write("a.txt", "one\ntwo\n" + marks("a-index") + "\n"); git("add", "a.txt"); staged.push(marks("a-index")); }
    write("a.txt", "one\ntwo\n" + marks("a") + "\n"); markers.push(marks("a"));
    // b.txt, which the target changes: nothing, an edit, a flag, a flagged edit, or removed from the index with a file left in its place.
    const mode = Math.floor(random() * 5);
    if (mode === 1) { write("b.txt", "bee " + marks("b") + "\n"); markers.push(marks("b")); }
    if (mode === 2) git("update-index", "--assume-unchanged", "b.txt");
    if (mode === 3) { git("update-index", "--assume-unchanged", "b.txt"); write("b.txt", "bee " + marks("b-hidden") + "\n"); markers.push(marks("b-hidden")); }
    if (mode === 4) { git("rm", "-q", "--cached", "--", "b.txt"); kept["b.txt"] = "bee untracked " + marks("b-untracked") + "\n"; }
    // Files that are not tracked: where the target writes and elsewhere; a directory where HEAD has a file the target lacks.
    if (pick()) kept["u.txt"] = "untracked " + marks("u") + "\n";
    if (pick()) kept["i.txt"] = "ignored " + marks("i") + "\n";
    if (pick()) { mkdirSync(join(root, "d")); kept["d/x.txt"] = "untracked deep " + marks("d") + "\n"; }
    if (pick()) { git("rm", "-q", "x.txt"); mkdirSync(join(root, "x.txt")); kept["x.txt/p"] = "dir in place " + marks("xdir") + "\n"; }
    for (const [name, text] of Object.entries(kept)) write(name, text);
    let refused = "";
    try { await localGit(root, {kind: "switch", branch: "other", autostash: true}); }
    catch (error) { refused = error instanceof Error ? error.message : String(error); assert.ok(refusals.has(refused), "unexpected failure " + refused + " (seed " + seed + ")"); }
    for (const [name, text] of Object.entries(kept)) assert.ok(existsSync(join(root, name)) && read(name) === text, name + " lost (seed " + seed + ", " + refused + ")");
    const file = (name: string) => existsSync(join(root, name)) && statSync(join(root, name)).isFile() ? read(name) : "";
    let held = file("a.txt") + file("b.txt") + git("diff", "--cached");
    let inIndex = git("diff", "--cached");
    for (const entry of stashes()) {
      held += git("show", "--format=", "-p", entry) + git("show", "--format=", "-p", entry + "^2");
      inIndex += git("show", "--format=", "-p", entry + "^2");
    }
    for (const marker of markers) assert.ok(held.includes(marker), marker + " lost (seed " + seed + ", " + refused + ")");
    for (const marker of staged) assert.ok(inIndex.includes(marker), marker + " (the staged version) lost (seed " + seed + ", " + refused + ")");
  });
}
