// An invariant test for the actions that write into the working copy: a stash applied or popped, a cherry-pick, a revert, a
// merge, a rebase and the abort of a stopped merge. Layouts are built at random (a seeded generator over a small alphabet of paths
// that collide on purpose: a file and a directory of one name, names that differ only in case) on real Git, and what must hold,
// whatever the layout, is checked:
//   1. whether the action went through, was refused by the guard or stopped for any other reason, every untracked or ignored file
//      that existed before still exists with the same content;
//   2. when the guard refused (UNTRACKED_IN_THE_WAY, IGNORED_IN_THE_WAY, RESET_BLOCKED), nothing changed: HEAD, the index, the stash
//      list and every file outside .git are as they were.
// A refusal that was not needed is allowed (the guard is conservative); a loss is not. A failure prints the seed and the scenario.
//
// `GUARDS_FUZZ_CASES` and `GUARDS_FUZZ_SEED` change the size and the start; the committed default is a short run.
import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { localGit } from "../src/adapters/bb/local-git.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
const CASES = Number(process.env.GUARDS_FUZZ_CASES ?? 14);
const SEED = Number(process.env.GUARDS_FUZZ_SEED ?? 20261301);
const ACTIONS = ["stashApply", "stashPop", "cherryPick", "revert", "merge", "rebase", "abort"] as const;
/** `GUARDS_FUZZ_ACTION=abort` runs one action only (to aim a long run at a mutant). */
const ONLY = ACTIONS.find(name => name === process.env.GUARDS_FUZZ_ACTION);
const GUARD_CODES = new Set(["UNTRACKED_IN_THE_WAY", "IGNORED_IN_THE_WAY", "RESET_BLOCKED"]);

/** A small seeded generator (mulberry32): the same seed gives the same scenario on every machine. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return {chance: (p: number) => next() < p, int, pick: <T,>(items: readonly T[]): T => items[int(items.length)]!};
}
type Random = ReturnType<typeof generator>;

// `d` and `l` are directories only here: an ordinary layout never has a file against a directory (those are built on purpose below).
const POOL = ["a", "b", "d/f", "d/g", "e/x", "n.txt", "N.txt", "m.txt", "README.md", "readme.md", "l/y"];
/** Every commit has this subject: Git's name for a file/directory conflict carries it (`d~<hash> (fix ~1 a_b)`), and it has a `~`. */
const SUBJECT = "fix ~1 a/b";
type Tree = Map<string, string>;
const clash = (tree: Tree, path: string) => [...tree.keys()].some(other => other.startsWith(path + "/") || path.startsWith(other + "/"));
function mutate(tree: Tree, random: Random, tag: string): Tree {
  const out = new Map(tree);
  for (let step = 1 + random.int(3); step > 0; step--) {
    const path = random.pick(POOL);
    if (out.has(path)) { if (random.chance(0.5)) out.delete(path); else out.set(path, tag + step + "\n"); }
    else if (!clash(out, path)) out.set(path, tag + step + "\n");
  }
  return out;
}

/** The names Git gives the loser of a file/directory conflict (`d` against `d/`). */
const COMPANIONS = ["d~HEAD", "d~side", "d~Updated upstream", "d~Stashed changes", "d~HEAD_0"];
const FAMILY = ["d", "d/f", "d/g"];

async function runCase(seed: number, action: typeof ACTIONS[number], aim: "harmless" | "collide", fileAgainstDir = false) {
  const random = generator(seed);
  const log: string[] = [];
  const root = realpathSync(mkdtempSync(join(tmpdir(), "write-guards-fuzz-")));
  const git = (...args: string[]) => execFileSync("git", args, {cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
  const rev = (name: string) => git("rev-parse", name);
  const writeFile = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), {recursive: true}); writeFileSync(join(root, path), text); };
  const exists = (path: string) => { try { lstatSync(join(root, path)); return true; } catch { return false; } };
  /** The branch's next commit has exactly this tree. */
  const commitTree = (tree: Tree, message: string) => {
    git("rm", "-rfq", "--ignore-unmatch", ".");
    for (const [path, text] of tree) writeFile(path, text);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", SUBJECT);
    log.push(message + ": " + JSON.stringify([...tree.keys()]));
    return rev("HEAD");
  };
  /** The paths a commit changes against its parent (the given one for a merge commit). */
  const changedBy = (commit: string, mainline = 1) => git("diff", "--name-only", "--no-renames", commit + "^" + mainline, commit).split("\n").filter(Boolean);
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    // A directory that main renames while the other line adds a file to it: Git would carry the file into the new directory.
    const renamed = random.chance(0.3);
    // A file against a directory: one line has `d/f` (or a file `d`), main ends with the other kind; roles chosen at random.
    const fd = fileAgainstDir || random.chance(0.25);
    // Git names the file it saves aside with the commit's hash and subject (`d~2c104a1 (fix ~1 a_b)`) when the other side's file `d` meets our directory `d/`:
    // for a pick, a revert and a rebase that role is the one built, so that the name is exactly the one placed below.
    const theirsFile = ["cherryPick", "revert", "rebase"].includes(action) || random.chance(0.5);
    const theirsPath = theirsFile ? "d" : "d/f", oursPath = theirsFile ? "d/f" : "d";
    const scrub = (tree: Tree, path?: string, text = "") => { for (const name of FAMILY) tree.delete(name); if (path) tree.set(path, text); return tree; };
    const base = mutate(new Map([["c.txt", "base\n"]]), random, "t0-");
    if (renamed) { base.set("r/x.txt", "x\n"); base.set("r/y.txt", "y\n"); }
    if (fd) scrub(base, theirsPath, "base\n");
    commitTree(base, "base");
    git("switch", "-qc", "side");
    const sideTree = mutate(base, random, "s1-");
    sideTree.set("c.txt", "side\n");
    if (renamed) sideTree.set("r/n.txt", "new\n");
    if (fd) scrub(sideTree, theirsPath, "side\n");
    // An abort has something to put back when the other line deleted a file that the base had and main kept.
    const victim = action === "abort" ? [...base.keys()].find(path => path !== "c.txt" && !path.startsWith("r/") && !FAMILY.includes(path)) : undefined;
    if (victim) sideTree.delete(victim);
    const side1 = commitTree(sideTree, "side one");
    const side2Tree = mutate(sideTree, random, "s2-");
    if (renamed) side2Tree.set("r/n.txt", "new\n");
    if (fd) scrub(side2Tree, theirsPath, "side2\n");
    if (victim) side2Tree.delete(victim);
    const side2 = commitTree(side2Tree, "side two");
    git("switch", "-q", "main");
    const mainTree = mutate(base, random, "m1-");
    mainTree.set("c.txt", "main\n");
    if (fd) scrub(mainTree);
    if (victim && base.has(victim)) mainTree.set(victim, base.get(victim)!);
    const main1 = commitTree(mainTree, "main one");
    const main2Tree = mutate(mainTree, random, "m2-");
    if (fd) scrub(main2Tree, oursPath, "ours\n");
    if (renamed) for (const path of ["r/x.txt", "r/y.txt"]) { main2Tree.delete(path); main2Tree.set("r2/" + path.slice(2), "moved\n"); }
    const main2 = commitTree(main2Tree, "main two");
    const hint = new Set<string>([...main2Tree.keys(), ...side2Tree.keys(), ...sideTree.keys(), ...base.keys()]);
    /** Paths the action surely writes, when known: where a collision is aimed. */
    let written: string[] = [];
    let request: Parameters<typeof localGit>[1];
    if (action === "stashApply" || action === "stashPop") {
      // For a file against a directory the stash is made on the commit before main's last, and applied after main moved on.
      if (fd) git("reset", "-q", "--hard", main1);
      const stashed = fd ? scrub(mutate(mainTree, random, "st-"), theirsPath, "stash\n") : mutate(main2Tree, random, "st-");
      git("rm", "-rfq", "--ignore-unmatch", ".");
      for (const [path, text] of stashed) writeFile(path, text);
      if (random.chance(0.7)) git("add", "-A");
      const untracked = random.chance(0.4);
      git("stash", "push", "-q", ...(untracked ? ["-u"] : []));
      git("clean", "-fdxq");
      if (fd) git("reset", "-q", "--hard", main2);
      if (!git("stash", "list")) return {skipped: true as const};
      written = [...stashed.keys()].filter(path => main2Tree.get(path) !== stashed.get(path));
      request = {kind: action, stash: git("rev-parse", "stash@{0}")};
    } else if (action === "cherryPick" || action === "revert") {
      // Sometimes a merge commit, with its mainline.
      let commit = action === "cherryPick" ? random.chance(0.5) ? side1 : side2 : random.chance(0.5) ? main1 : main2;
      let mainline: number | undefined;
      let expected = main2;
      if (random.chance(0.3)) {
        git("switch", "-qc", "mc", "main");
        try {
          git("merge", "-q", "--no-ff", "-X", "theirs", "-m", SUBJECT, "side");
          commit = rev("HEAD");
          mainline = 1 + random.int(2);
          if (action === "cherryPick") { git("switch", "-q", "main"); git("branch", "-qD", "mc"); } else expected = commit;
        } catch { try { git("merge", "--abort"); } catch { git("reset", "-q", "--hard"); } git("switch", "-q", "main"); git("branch", "-qD", "mc"); }
      }
      written = changedBy(commit, mainline ?? 1);
      request = {kind: action, commit, expected, noCommit: random.chance(0.3), ...(mainline ? {mainline} : {})};
    } else if (action === "merge") {
      written = git("diff", "--name-only", "--no-renames", main2, side2).split("\n").filter(Boolean);
      request = {kind: "merge", ref: "refs/heads/side", target: side2, expected: main2, fastForward: false};
    } else if (action === "rebase") {
      git("switch", "-q", "side");
      written = [...new Set([...changedBy(side1), ...changedBy(side2), ...git("diff", "--name-only", "--no-renames", side2, main2).split("\n").filter(Boolean)])];
      request = {kind: "rebase", ref: "refs/heads/main", target: main2, expected: side2};
    } else {
      // An abort after a stopped merge, rebase or cherry-pick.
      const how = random.pick(["merge", "rebase", "cherryPick"] as const);
      let started;
      if (how === "merge") started = await localGit(root, {kind: "merge", ref: "refs/heads/side", target: side2, expected: main2, fastForward: false}).catch(() => null);
      else if (how === "rebase") { git("switch", "-q", "side"); started = await localGit(root, {kind: "rebase", ref: "refs/heads/main", target: main2, expected: side2}).catch(() => null); }
      else started = await localGit(root, {kind: "cherryPick", commit: side1, expected: main2, noCommit: false}).catch(() => null);
      log.push("abort after " + how);
      if (!started?.sequence) return {skipped: true as const};
      // What the abort puts back: tracked paths of the commit it returns to that are gone from the disk now.
      written = git("ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean).filter(path => !exists(path));
      if (how === "rebase") written.push(...git("ls-tree", "-r", "--name-only", side2).split("\n").filter(Boolean).filter(path => !exists(path)));
      request = {kind: "abort"};
    }
    // The names Git gives for these actions carry the hash and the subject: computed exactly (a `/` becomes `_`).
    const short = (commit: string) => git("rev-parse", "--short", commit);
    const label = SUBJECT.replace("/", "_");
    const themed = !fd ? [] : request.kind === "cherryPick" ? ["d~" + short(request.commit) + " (" + label + ")"]
      : request.kind === "revert" ? ["d~parent of " + short(request.commit) + " (" + label + ")"]
      : request.kind === "rebase" ? [side1, side2].map(commit => "d~" + short(commit) + " (" + label + ")") : [];
    // Only the exact names for these three (a classic `d~HEAD` beside would be caught by the second line, the rule about names, and hide the first).
    if (fd) for (const name of themed.length ? themed : COMPANIONS) { hint.add(name); written.push(name); }
    if (renamed) { hint.add("r2/n.txt"); if (action !== "stashApply" && action !== "stashPop") written.push("r2/n.txt"); }
    // Ignored (or, sometimes, untracked) files at paths the action may write: preferably ones that are not on disk now.
    const placed: string[] = [];
    if (fd && aim === "collide") {
      // Where Git would put the loser of the conflict: always taken in the aimed layouts (every name Git may use for a rebase's commits).
      for (const name of themed.length ? themed : [random.pick(COMPANIONS)]) {
        writeFile(name, "mine " + name + "\n");
        appendFileSync(join(root, ".git", "info", "exclude"), "/" + name + "\n");
        placed.push(name);
      }
    }
    for (let want = 1 + random.int(3); want > 0; want--) {
      // "collide": at a path the action writes; "harmless": only where nothing is written (the guard has no reason to refuse).
      const free = (aim === "collide" ? written : [...hint].filter(path => !written.includes(path))).filter(path => !exists(path));
      const spare = POOL.filter(path => !exists(path) && (aim === "collide" || !written.includes(path)));
      const path = random.chance(0.85) && free.length ? random.pick(free) : spare.length ? random.pick(spare) : null;
      if (path === null || placed.includes(path)) continue;
      const parentIsFile = path.split("/").slice(0, -1).some((_, index, parts) => { const parent = parts.slice(0, index + 1).join("/"); return exists(parent) && !lstatSync(join(root, parent)).isDirectory(); });
      // A directory of tracked files where the path would be a file, and a file of that name tracked, are not "untracked or ignored".
      if (parentIsFile || git("ls-files", "-z", "--", path, path + "/") !== "") continue;
      writeFile(path, "mine " + path + "\n");
      if (random.chance(0.85) || request.kind === "merge" || request.kind === "rebase") appendFileSync(join(root, ".git", "info", "exclude"), "/" + path + "\n");
      placed.push(path);
    }
    log.push("placed: " + JSON.stringify(placed));
    const files = () => git("ls-files", "--others", "-z").split("\0").filter(Boolean);
    const before = new Map(files().map(path => [path, readFileSync(join(root, path), "utf8")] as const));
    const everything = () => [rev("HEAD"), git("ls-files", "-s"), git("stash", "list"), git("status", "--porcelain=v2", "--ignored"),
      execFileSync("find", [".", "-path", "./.git", "-prune", "-o", "-type", "f", "-exec", "shasum", "{}", "+"], {cwd: root, encoding: "utf8"})].join("\n--\n");
    const snapshot = everything();
    let outcome = "done";
    try { await localGit(root, request); }
    catch (error) { outcome = error instanceof Error ? error.message : String(error); }
    log.push("action: " + action + " -> " + outcome);
    for (const [path, text] of before) {
      assert.ok(exists(path), "lost " + path + " (" + outcome + ")");
      assert.equal(readFileSync(join(root, path), "utf8"), text, "changed " + path + " (" + outcome + ")");
    }
    // An ordinary layout (no file against a directory) is never refused by the file/directory check of a pick, a revert or a rebase.
    if (!fd && ["cherryPick", "revert", "rebase"].includes(action)) assert.notEqual(outcome, "RESET_BLOCKED", "a false refusal");
    if (GUARD_CODES.has(outcome)) assert.equal(everything(), snapshot, "a refusal changed something (" + outcome + ")");
    return {skipped: false as const, outcome};
  } catch (error) {
    throw new Error("seed " + seed + ", action " + action + "\n" + log.join("\n") + "\n" + (error instanceof Error ? error.message : String(error)));
  } finally { rmSync(root, {recursive: true, force: true}); }
}

test("write guards: nothing untracked or ignored is lost, a refusal changes nothing (" + CASES + " seeded layouts)", async () => {
  const outcomes = new Map<string, number>();
  const note = (action: string, result: Awaited<ReturnType<typeof runCase>>) => {
    const key = action + ":" + (result.skipped ? "skipped" : result.outcome);
    outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
  };
  for (let index = 0; index < CASES; index++) {
    const action = ONLY ?? ACTIONS[index % ACTIONS.length]!;
    const round = ONLY ? 1 : Math.floor(index / ACTIONS.length);
    // The first round places files where nothing is written; the second where the action writes, with a file against a directory for the six that merge.
    note(action, await runCase(SEED + index, action, round === 0 ? "harmless" : "collide", round === 1 && action !== "abort"));
  }
  console.log("guards fuzz seed " + SEED + ", " + CASES + " cases: " + JSON.stringify(Object.fromEntries([...outcomes].sort())));
  // Both sides of every action must be seen: a guard that always refuses (or never does) would pass the invariant. An action that
  // lacks one gets more cases of the kind that shows it (fixed seeds after the run's own, a few at most), then the test fails.
  if (ONLY) return;
  const count = (action: string, refused: boolean) => [...outcomes].filter(([key]) => key.startsWith(action + ":")
    && (refused ? GUARD_CODES.has(key.split(":")[1]!) : key.endsWith(":done"))).reduce((sum, [, n]) => sum + n, 0);
  for (const action of ACTIONS) {
    for (const refused of [false, true]) {
      for (let extra = 0; extra < 8 && !count(action, refused); extra++) {
        note(action, await runCase(SEED + 1000 + extra, action, refused ? "collide" : "harmless", refused && extra % 2 === 0 && action !== "abort"));
      }
      assert.ok(count(action, refused), action + (refused ? " was never refused" : " never went through"));
    }
  }
});
