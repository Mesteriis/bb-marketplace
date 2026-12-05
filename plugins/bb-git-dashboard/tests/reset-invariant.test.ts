// An invariant test for `reset --hard` and `--keep` on real Git. A hand-built list of dangerous layouts found a new hole in
// every review round, so this builds layouts at random (a seeded generator, small alphabet of paths that collide on
// purpose) and checks what must hold, whatever the layout:
//   1. if the reset went through, every untracked or ignored file that existed before still exists, with the same content;
//   2. after a hard reset, the tracked files are the target's, byte for byte;
//   3. if it was refused (UNTRACKED_IN_THE_WAY or RESET_BLOCKED), nothing in the working copy or the head changed.
// A refusal that was not needed is allowed (the check is conservative); a loss is not. A failure prints the seed and the
// whole scenario. `RESET_FUZZ_CASES` and `RESET_FUZZ_SEED` change the size and the start: the committed default is a fixed set of
// 100 cases (95 s alone, about 230 s inside the whole check). A generator that cannot build a layout cannot find its hole: when a hole is found by hand, add the layout here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
const CASES = Number(process.env.RESET_FUZZ_CASES ?? 100);
const SEED = Number(process.env.RESET_FUZZ_SEED ?? 20261205);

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
  return {
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}
type Random = ReturnType<typeof generator>;

const POOL = ["a", "b", "d", "d/f", "d/g", "d/g/h", "u", "u/p", "u/p/f", "README.md", "readme.md", "l", "l/f", "e/x", "q/r/s/t", "d0/d1/d2/f"];
type Node = { kind: "file"; data: string } | { kind: "link"; data: string };
type Tree = Map<string, Node>;
const parents = (path: string) => { const parts = path.split("/"); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/")); };
const clashes = (a: string, b: string) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x === y || x.startsWith(y + "/") || y.startsWith(x + "/"); };

/** A tree of files and links whose paths do not clash with each other (no file where a directory is, no two names that differ in case). */
function tree(random: Random, label: string): Tree {
  const result: Tree = new Map();
  const order = [...POOL].sort(() => random.int(3) - 1);
  for (const path of order) {
    if (!random.chance(0.4) || [...result.keys()].some(other => clashes(path, other))) continue;
    result.set(path, ["l", "d", "u", "a"].includes(path) && random.chance(0.3) ? { kind: "link", data: "a" } : { kind: "file", data: label + ":" + path + ":" + random.int(1000) });
  }
  return result;
}

const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const put = (root: string, path: string, node: Node) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  if (node.kind === "link") symlinkSync(node.data, join(root, path)); else writeFileSync(join(root, path), node.data);
};
const describe = (value: Tree) => [...value].map(([path, node]) => path + (node.kind === "link" ? "->" + node.data : "")).join(" ") || "(empty)";

type Seen = { kind: "file" | "link" | "dir"; data: string };
/** Every entry of the working copy outside the top `.git`, folders included; content as a hash, a link as its target. */
function snapshot(root: string): Map<string, Seen> {
  const seen = new Map<string, Seen>();
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative ? relative + "/" + entry.name : entry.name;
      if (path === ".git") continue;
      if (entry.isSymbolicLink()) seen.set(path, { kind: "link", data: readlinkSync(join(root, path)) });
      else if (entry.isDirectory()) { seen.set(path, { kind: "dir", data: "" }); walk(path); }
      else seen.set(path, { kind: "file", data: createHash("sha1").update(readFileSync(join(root, path))).digest("hex") });
    }
  };
  walk("");
  return seen;
}
const same = (a: Map<string, Seen>, b: Map<string, Seen>) => a.size === b.size && [...a].every(([path, entry]) => { const other = b.get(path); return other?.kind === entry.kind && other.data === entry.data; });

type Scenario = { seed: number; head: Tree; target: Tree; ops: string[]; mode: "hard" | "keep" };

function operate(root: string, outside: string, random: Random, scenario: Scenario) {
  const names = [...new Set([...POOL, ...scenario.head.keys(), ...scenario.target.keys(), ...[...scenario.head.keys(), ...scenario.target.keys()].flatMap(parents)])];
  const tracked = () => run(root, "ls-files", "-z").split("\0").filter(Boolean);
  const attempt = (description: string, action: () => void) => { try { action(); scenario.ops.push(description); } catch { /* an operation that does not fit this layout is skipped */ } };
  /** Puts something untracked where a tracked path was: a file where a directory of it was, or a directory where the file was. */
  const shadow = (tracked: string, tag: string) => {
    const above = [...parents(tracked), tracked].find(candidate => !lstatOrNull(join(root, candidate)));
    if (above && random.chance(0.6)) put(root, above, { kind: "file", data: "shadow:" + tag });
    else put(root, tracked + "/inner", { kind: "file", data: "shadow:" + tag });
  };
  const count = random.int(9);
  for (let step = 0; step < count; step++) {
    const path = random.pick(names);
    const files = tracked();
    const tag = String(random.int(100000));
    switch (random.int(14)) {
      case 0: attempt("untracked file " + path, () => { if (lstatOrNull(join(root, path))) throw new Error("exists"); put(root, path, { kind: "file", data: "untracked:" + tag }); }); break;
      case 1: attempt("untracked directory " + path, () => { if (lstatOrNull(join(root, path))) throw new Error("exists"); put(root, path + "/inner", { kind: "file", data: "untracked:" + tag }); }); break;
      case 2: attempt("untracked link " + path, () => { if (lstatOrNull(join(root, path))) throw new Error("exists"); mkdirSync(dirname(join(root, path)), { recursive: true }); symlinkSync(outside, join(root, path)); }); break;
      case 3: attempt("nested repository " + path, () => { if (lstatOrNull(join(root, path))) throw new Error("exists"); mkdirSync(join(root, path), { recursive: true }); run(join(root, path), "init", "-q"); writeFileSync(join(root, path, "own.txt"), "nested:" + tag); }); break;
      case 4: attempt("ignored file " + path, () => { if (files.includes(path) || lstatOrNull(join(root, path))) throw new Error("tracked or exists"); appendFileSync(join(root, ".git", "info", "exclude"), "/" + path + "\n"); put(root, path, { kind: "file", data: "ignored:" + tag }); }); break;
      case 5: attempt("git rm " + path, () => { run(root, "rm", "-rq", "--", path); }); break;
      case 6: attempt("git rm --cached " + path, () => { run(root, "rm", "-rq", "--cached", "--", path); }); break;
      case 7: attempt("edit " + path, () => { if (!files.includes(path) || lstatSync(join(root, path)).isSymbolicLink()) throw new Error("not a tracked file"); appendFileSync(join(root, path), "\nedit " + tag); }); break;
      case 8: attempt("delete " + path + " from the working copy", () => { if (!files.includes(path)) throw new Error("not tracked"); rmSync(join(root, path), { recursive: true, force: true }); }); break;
      case 9: attempt("assume-unchanged and edit " + path, () => { if (!files.includes(path) || lstatSync(join(root, path)).isSymbolicLink()) throw new Error("not a tracked file"); run(root, "update-index", "--assume-unchanged", "--", path); appendFileSync(join(root, path), "\nhidden " + tag); }); break;
      case 11: case 12: {
        const victim = files.length ? random.pick(files) : "";
        const removeIndex = random.chance(0.5);
        attempt((removeIndex ? "git rm " : "delete ") + victim + ", then something untracked in its place", () => {
          if (!victim) throw new Error("nothing tracked");
          if (removeIndex) run(root, "rm", "-rq", "--", victim); else rmSync(join(root, victim), { recursive: true, force: true });
          shadow(victim, tag);
        });
        break;
      }
      default: attempt("edit and stage " + path, () => { if (!files.includes(path) || lstatSync(join(root, path)).isSymbolicLink()) throw new Error("not a tracked file"); appendFileSync(join(root, path), "\nstaged " + tag); run(root, "add", "--", path); }); break;
    }
  }
}
function lstatOrNull(path: string) { try { return lstatSync(path); } catch { return null; } }

/** Builds the layout, resets, and returns what went wrong (an empty list when nothing did). */
async function runCase(seed: number, parent: string): Promise<{ problems: string[]; scenario: Scenario; outcome: string }> {
  const random = generator(seed);
  const root = join(parent, "w" + seed);
  const outside = join(parent, "outside" + seed);
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "outside");
  run(parent, "init", "-q", "-b", "main", root);
  run(root, "config", "user.name", "Fixture");
  run(root, "config", "user.email", "fixture@example.invalid");
  const scenario: Scenario = { seed, head: tree(random, "head"), target: tree(random, "target"), ops: [], mode: random.chance(0.8) ? "hard" : "keep" };
  for (const [path, node] of scenario.head) put(root, path, node);
  run(root, "add", "-A");
  run(root, "commit", "-q", "--allow-empty", "-m", "head");
  const head = run(root, "rev-parse", "HEAD");
  run(root, "switch", "-qc", "target");
  run(root, "rm", "-rfq", "--ignore-unmatch", ".");
  for (const [path, node] of scenario.target) put(root, path, node);
  run(root, "add", "-A");
  run(root, "commit", "-q", "--allow-empty", "-m", "target");
  const target = run(root, "rev-parse", "HEAD");
  run(root, "switch", "-q", "main");
  operate(root, outside, random, scenario);

  const { localGit } = await import("../src/adapters/bb/local-git.ts");
  const before = snapshot(root);
  const index = new Set(run(root, "ls-files", "-z").split("\0").filter(Boolean));
  const untracked = [...before].filter(([path, entry]) => entry.kind !== "dir" && !index.has(path));
  const problems: string[] = [];
  let outcome = "went through";
  const preview = await localGit(root, { kind: "resetPreview", target, mode: scenario.mode }).catch((error: Error) => { problems.push("the preview failed: " + error.message); return null; });
  if (!preview) return { problems, scenario, outcome: "preview failed" };
  let refused: string | null = null;
  try {
    await localGit(root, { kind: "reset", target, mode: scenario.mode, expected: head, state: preview.resetPreview!.state });
  } catch (error) { refused = (error as Error).message; }
  const after = snapshot(root);
  if (refused !== null) {
    outcome = "refused " + refused;
    if (!["UNTRACKED_IN_THE_WAY", "RESET_BLOCKED"].includes(refused)) problems.push("refused with an unexpected code: " + refused);
    if (!same(before, after)) problems.push("a refused reset changed the working copy");
    if (run(root, "rev-parse", "HEAD") !== head) problems.push("a refused reset moved HEAD");
    return { problems, scenario, outcome };
  }
  for (const [path, entry] of untracked) {
    const now = after.get(path);
    if (!now) problems.push("LOST untracked or ignored " + entry.kind + " " + path);
    else if (now.kind !== entry.kind || now.data !== entry.data) problems.push("CHANGED untracked or ignored " + path);
  }
  if (run(root, "rev-parse", "HEAD") !== target) problems.push("HEAD is not the target");
  if (scenario.mode === "hard") {
    for (const [path, node] of scenario.target) {
      const now = after.get(path);
      const expected = node.kind === "link" ? { kind: "link", data: node.data } : { kind: "file", data: createHash("sha1").update(node.data).digest("hex") };
      if (!now || now.kind !== expected.kind || now.data !== expected.data) problems.push("tracked file " + path + " is not the target's");
    }
    const listed = run(root, "ls-files", "-z").split("\0").filter(Boolean).sort();
    if (JSON.stringify(listed) !== JSON.stringify([...scenario.target.keys()].sort())) problems.push("the index is not the target's tree");
  }
  return { problems, scenario, outcome };
}

test("a reset that goes through never loses an untracked or ignored file; a refused one changes nothing", async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "git-reset-invariant-")));
  const started = performance.now();
  const failures: string[] = [];
  const outcomes = new Map<string, number>();
  try {
    for (let index = 0; index < CASES; index++) {
      const seed = SEED + index;
      const { problems, scenario, outcome } = await runCase(seed, parent);
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      if (problems.length) failures.push("seed " + seed + " (" + scenario.mode + ")\n  head:   " + describe(scenario.head) + "\n  target: " + describe(scenario.target)
        + "\n  then:   " + (scenario.ops.join("; ") || "(nothing)") + "\n  " + problems.join("\n  "));
      rmSync(join(parent, "w" + seed), { recursive: true, force: true });
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  console.log("reset invariant: " + CASES + " cases from seed " + SEED + " in " + seconds + " s; " + [...outcomes].map(([key, value]) => value + " " + key).join(", "));
  assert.equal(failures.length, 0, failures.length + " of " + CASES + " cases broke the invariant (set RESET_FUZZ_SEED to replay):\n" + failures.slice(0, 8).join("\n"));
});
