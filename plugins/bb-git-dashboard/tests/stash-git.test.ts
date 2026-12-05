import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads } from "../src/core/git.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const service = () => import("../src/adapters/bb/local-git.ts");
const write = (name: string, text: string) => writeFileSync(join(root, name), text);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "git-stash-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\n");
  write("b.txt", "two\n");
  git("add", "--", "a.txt", "b.txt");
  git("commit", "-qm", "Initial");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("stash reads are reads, writes are not", () => {
  assert.ok(reads.has("stashList") && reads.has("stashShow"));
  for (const kind of ["stashSave", "stashApply", "stashPop", "stashDrop"] as const) assert.ok(!reads.has(kind));
  assert.equal(gitAction.safeParse({ kind: "stashSave", mode: "all" }).success, true);
  assert.equal(gitAction.safeParse({ kind: "stashSave", mode: "everything" }).success, false);
  assert.equal(gitAction.safeParse({ kind: "stashPop", stash: "main@{0}" }).success, false);
});

test("saves tracked changes with a message and leaves untracked files", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nchanged\n");
  write("new.txt", "fresh\n");
  const saved = await localGit(root, { kind: "stashSave", mode: "all", message: "work in progress" });
  assert.equal(saved.stashes?.length, 1);
  assert.match(saved.stashes![0].message, /work in progress/);
  assert.equal(saved.stashes![0].hash, git("rev-parse", "stash@{0}").trim());
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  assert.ok(existsSync(join(root, "new.txt")));
  assert.deepEqual(saved.files, [{ path: "new.txt", index: "?", worktree: "?" }]);
});

test("untracked mode takes untracked files too", async () => {
  const { localGit } = await service();
  write("new.txt", "fresh\n");
  const saved = await localGit(root, { kind: "stashSave", mode: "untracked" });
  assert.equal(saved.stashes?.length, 1);
  assert.ok(!existsSync(join(root, "new.txt")));
  assert.deepEqual(saved.files, []);
});

test("staged mode takes only the index and keeps the other edits", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nstaged\n");
  git("add", "--", "a.txt");
  write("b.txt", "two\nloose\n");
  const saved = await localGit(root, { kind: "stashSave", mode: "staged", message: "index only" });
  assert.equal(saved.stashes?.length, 1);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "two\nloose\n");
});

test("refuses to stash a clean tree, or an untracked-only tree in the tracked mode", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "stashSave", mode: "all" }), /NOTHING_TO_STASH/);
  write("new.txt", "fresh\n");
  await assert.rejects(localGit(root, { kind: "stashSave", mode: "all" }), /NOTHING_TO_STASH/);
  await assert.rejects(localGit(root, { kind: "stashSave", mode: "staged" }), /NOTHING_TO_STASH/);
  assert.equal(git("stash", "list"), "");
});

test("lists newest first and shows the patch of tracked and untracked files", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nfirst\n");
  await localGit(root, { kind: "stashSave", mode: "all", message: "older" });
  write("b.txt", "two\nsecond\n");
  write("new.txt", "fresh\n");
  await localGit(root, { kind: "stashSave", mode: "untracked", message: "newer" });
  const listed = await localGit(root, { kind: "stashList" });
  assert.equal(listed.stashes?.length, 2);
  assert.match(listed.stashes![0].message, /newer/);
  assert.match(listed.stashes![1].message, /older/);
  const patch = await localGit(root, { kind: "stashShow", stash: listed.stashes![0].hash });
  assert.match(patch.text!, /^\+second$/m);
  assert.match(patch.text!, /^\+\+\+ b\/new\.txt$/m);
  assert.match(patch.text!, /^\+fresh$/m);
});

test("apply keeps the entry, pop and drop remove it, and a hash survives a shift of positions", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nfirst\n");
  const first = (await localGit(root, { kind: "stashSave", mode: "all", message: "first" })).stashes![0].hash;
  write("b.txt", "two\nsecond\n");
  const second = (await localGit(root, { kind: "stashSave", mode: "all", message: "second" })).stashes![0].hash;
  // `first` is stash@{1} now: the position moved, the hash did not.
  const applied = await localGit(root, { kind: "stashApply", stash: first });
  assert.deepEqual(applied.stashOutcome, { applied: true, kept: true, conflicts: [] });
  assert.equal(applied.stashes?.length, 2);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nfirst\n");
  git("checkout", "--", "a.txt");
  const popped = await localGit(root, { kind: "stashPop", stash: first });
  assert.deepEqual(popped.stashOutcome, { applied: true, kept: false, conflicts: [] });
  assert.deepEqual(popped.stashes?.map(entry => entry.hash), [second]);
  git("checkout", "--", "a.txt");
  const dropped = await localGit(root, { kind: "stashDrop", stash: second });
  assert.deepEqual(dropped.stashes, []);
  assert.equal(git("stash", "list"), "");
});

test("a stash that moved or never existed is refused", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nfirst\n");
  const hash = (await localGit(root, { kind: "stashSave", mode: "all" })).stashes![0].hash;
  await localGit(root, { kind: "stashDrop", stash: hash });
  for (const kind of ["stashApply", "stashPop", "stashDrop", "stashShow"] as const) {
    await assert.rejects(localGit(root, { kind, stash: hash }), /STALE_STASH/);
  }
  await assert.rejects(localGit(root, { kind: "stashPop", stash: "0".repeat(40) }), /STALE_STASH/);
});

test("pop that conflicts keeps the entry, names the files, and the conflict reads and resolves without a sequence", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nmine\n");
  const hash = (await localGit(root, { kind: "stashSave", mode: "all" })).stashes![0].hash;
  write("a.txt", "one\ntheirs\n");
  git("commit", "-aqm", "Other edit");
  const popped = await localGit(root, { kind: "stashPop", stash: hash });
  assert.deepEqual(popped.stashOutcome, { applied: false, kept: true, conflicts: ["a.txt"] });
  assert.equal(popped.stashes?.length, 1);
  assert.equal(popped.sequence ?? null, null);
  const conflict = await localGit(root, { kind: "conflict", path: "a.txt" });
  assert.equal(conflict.conflict?.ours, "one\ntheirs\n");
  assert.equal(conflict.conflict?.theirs, "one\nmine\n");
  const taken = await localGit(root, { kind: "take", path: "a.txt", side: "theirs", expected: conflict.conflict!.sha256 });
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nmine\n");
  assert.equal(taken.files?.some(file => file.index === "U"), false);
  // The owner drops the kept entry by its hash once the result is what they want.
  const dropped = await localGit(root, { kind: "stashDrop", stash: hash });
  assert.deepEqual(dropped.stashes, []);
});

test("an apply refused for local changes in the way changes nothing and says so", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nstashed\n");
  const hash = (await localGit(root, { kind: "stashSave", mode: "all" })).stashes![0].hash;
  mkdirSync(join(root, "dir"));
  write("a.txt", "one\nlocal\n");
  await assert.rejects(localGit(root, { kind: "stashPop", stash: hash }), /STASH_BLOCKED/);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nlocal\n");
  assert.equal(git("stash", "list").trim().split("\n").length, 1);
});

/** The stash code over a Git that lets a test act between two of its calls. */
async function stashWith(before: (args: string[]) => void) {
  const { gitRunner } = await import("../src/adapters/bb/git-process.ts");
  const { stashGit } = await import("../src/adapters/bb/stash-git.ts");
  const { localGit } = await service();
  const real = gitRunner(root);
  const git: typeof real = (args, options) => { before(args); return real(args, options); };
  return { localGit, run: (action: Parameters<typeof stashGit>[1]) => stashGit({ git, root, status: () => localGit(root, { kind: "status" }) }, action) };
}

for (const kind of ["stashApply", "stashPop"] as const) {
  test(kind + " acts on the requested entry when another one is saved between the lookup and the run", async () => {
    write("a.txt", "one\nwanted\n");
    const { localGit } = await service();
    const wanted = (await localGit(root, { kind: "stashSave", mode: "all", message: "wanted" })).stashes![0].hash;
    let raced = false;
    const { run } = await stashWith(args => {
      // Another worktree saves its own entry the moment the plugin asks Git to apply.
      if (!raced && args.includes("stash") && (args.includes("apply") || args.includes("pop"))) {
        raced = true;
        write("b.txt", "two\nintruder\n");
        git("stash", "push", "-m", "intruder");
      }
    });
    const result = await run({ kind, stash: wanted });
    assert.ok(raced);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nwanted\n");
    assert.equal(readFileSync(join(root, "b.txt"), "utf8"), "two\n");
    const left = git("stash", "list", "--format=%H %gs").split("\n").filter(Boolean);
    assert.equal(left.some(line => line.startsWith(wanted)), kind === "stashApply");
    assert.equal(left.some(line => line.includes("intruder")), true);
    assert.equal(result.stashOutcome?.kept, kind === "stashApply");
  });

  test(kind + " is refused for unresolved files and for a merge in progress", async () => {
    const { localGit } = await service();
    write("a.txt", "one\nmine\n");
    const hash = (await localGit(root, { kind: "stashSave", mode: "all" })).stashes![0].hash;
    git("switch", "-qc", "other");
    write("a.txt", "one\nother\n");
    git("commit", "-aqm", "Other");
    git("switch", "-q", "main");
    write("a.txt", "one\nmain\n");
    git("commit", "-aqm", "Main");
    // A merge that stops in a conflict: files unresolved and a merge in progress.
    assert.throws(() => git("merge", "other"));
    await assert.rejects(localGit(root, { kind, stash: hash }), /UNMERGED_PATH/);
    git("checkout", "--ours", "a.txt");
    git("add", "a.txt");
    // Resolved, but the merge is not finished.
    await assert.rejects(localGit(root, { kind, stash: hash }), /GIT_SEQUENCE_ACTIVE/);
    assert.equal(git("stash", "list").trim().split("\n").length, 1);
  });
}

test("unresolved files left by another operation block an apply with the same refusal", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nmine\n");
  const hash = (await localGit(root, { kind: "stashSave", mode: "all" })).stashes![0].hash;
  write("a.txt", "one\ntheirs\n");
  git("commit", "-aqm", "Other edit");
  const head = git("rev-parse", "HEAD").trim();
  git("branch", "side", "HEAD~1");
  git("switch", "-q", "side");
  write("a.txt", "one\nside\n");
  git("commit", "-aqm", "Side edit");
  const side = git("rev-parse", "HEAD").trim();
  git("switch", "-q", "main");
  await localGit(root, { kind: "cherryPick", commit: side, expected: head, noCommit: true });
  await assert.rejects(localGit(root, { kind: "stashApply", stash: hash }), /UNMERGED_PATH/);
});
