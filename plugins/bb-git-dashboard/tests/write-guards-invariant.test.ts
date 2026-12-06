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

const POOL = ["a", "b", "d", "d/f", "d/g", "e/x", "n.txt", "N.txt", "m.txt", "README.md", "readme.md", "l/y", "l"];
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

async function runCase(seed: number, action: typeof ACTIONS[number]) {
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
    git("commit", "-q", "--allow-empty", "-m", message);
    log.push(message + ": " + JSON.stringify([...tree.keys()]));
    return rev("HEAD");
  };
  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.invalid");
    const base = mutate(new Map([["c.txt", "base\n"]]), random, "t0-");
    commitTree(base, "base");
    git("switch", "-qc", "side");
    const sideTree = mutate(base, random, "s1-");
    sideTree.set("c.txt", "side\n");
    const side1 = commitTree(sideTree, "side one");
    const side2Tree = mutate(sideTree, random, "s2-");
    const side2 = commitTree(side2Tree, "side two");
    git("switch", "-q", "main");
    const mainTree = mutate(base, random, "m1-");
    mainTree.set("c.txt", "main\n");
    const main1 = commitTree(mainTree, "main one");
    const main2Tree = mutate(mainTree, random, "m2-");
    const main2 = commitTree(main2Tree, "main two");
    const hint = new Set<string>([...main2Tree.keys(), ...side2Tree.keys(), ...sideTree.keys(), ...base.keys()]);
    let request: Parameters<typeof localGit>[1];
    if (action === "stashApply" || action === "stashPop") {
      const stashed = mutate(main2Tree, random, "st-");
      git("rm", "-rfq", "--ignore-unmatch", ".");
      for (const [path, text] of stashed) writeFile(path, text);
      if (random.chance(0.7)) git("add", "-A");
      const untracked = random.chance(0.4);
      git("stash", "push", "-q", ...(untracked ? ["-u"] : []));
      git("clean", "-fdxq");
      if (!git("stash", "list")) return {skipped: true as const};
      for (const path of stashed.keys()) hint.add(path);
      request = {kind: action, stash: git("rev-parse", "stash@{0}")};
    } else if (action === "cherryPick") request = {kind: "cherryPick", commit: random.chance(0.5) ? side1 : side2, expected: main2, noCommit: random.chance(0.3)};
    else if (action === "revert") request = {kind: "revert", commit: random.chance(0.5) ? main1 : main2, expected: main2, noCommit: random.chance(0.3)};
    else if (action === "merge") request = {kind: "merge", ref: "refs/heads/side", target: side2, expected: main2, fastForward: false};
    else if (action === "rebase") {
      git("switch", "-q", "side");
      request = {kind: "rebase", ref: "refs/heads/main", target: main2, expected: side2};
    } else {
      const started = await localGit(root, {kind: "merge", ref: "refs/heads/side", target: side2, expected: main2, fastForward: false}).catch(() => null);
      if (!started?.sequence) return {skipped: true as const};
      request = {kind: "abort"};
    }
    // Ignored (or, sometimes, untracked) files at paths the action may write: preferably ones that are not on disk now.
    const placed: string[] = [];
    for (let want = 1 + random.int(3); want > 0; want--) {
      const free = [...hint].filter(path => !exists(path)), spare = POOL.filter(path => !exists(path));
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
    if (GUARD_CODES.has(outcome)) assert.equal(everything(), snapshot, "a refusal changed something (" + outcome + ")");
    return {skipped: false as const, outcome};
  } catch (error) {
    throw new Error("seed " + seed + ", action " + action + "\n" + log.join("\n") + "\n" + (error instanceof Error ? error.message : String(error)));
  } finally { rmSync(root, {recursive: true, force: true}); }
}

test("write guards: nothing untracked or ignored is lost, a refusal changes nothing (" + CASES + " seeded layouts)", async () => {
  const outcomes = new Map<string, number>();
  for (let index = 0; index < CASES; index++) {
    const action = ONLY ?? ACTIONS[index % ACTIONS.length]!;
    const result = await runCase(SEED + index, action);
    const key = action + ":" + (result.skipped ? "skipped" : result.outcome);
    outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
  }
  console.log("guards fuzz seed " + SEED + ", " + CASES + " cases: " + JSON.stringify(Object.fromEntries([...outcomes].sort())));
});
