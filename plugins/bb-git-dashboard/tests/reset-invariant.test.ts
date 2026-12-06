// An invariant test for `reset --hard` and `--keep` on real Git. A hand-built list of dangerous layouts found a new hole in
// every review round, so this builds layouts at random (a seeded generator, a small alphabet of paths that collide on
// purpose) and checks what must hold, whatever the layout:
//   1. if the reset went through, every untracked or ignored file that existed before still exists, with the same content
//      and mode, and so does every untracked empty directory;
//   2. after a hard reset, the index is the target's tree and the tracked files are the target's, byte for byte, with their
//      execute bit (files marked skip-worktree excepted: Git leaves those);
//   3. if it was refused (UNTRACKED_IN_THE_WAY or RESET_BLOCKED), nothing changed: the working copy with its modes, the index, HEAD.
// A refusal that was not needed is allowed (the check is conservative); a loss is not. The two trees share paths with the same
// content, with other content, with another kind (file, link, submodule) or with only the execute bit changed: the holes of
// earlier rounds were all in paths that are the same in HEAD and the target. A failure prints the seed and the whole scenario.
//
// `RESET_FUZZ_CASES` and `RESET_FUZZ_SEED` change the size and the start. The committed default is 28 cases from a fixed seed plus
// REGRESSION_SEEDS, the seeds that found a hole or killed a mutant of the check (six of them lie inside the range of the fixed seed,
// so 33 different seeds run, and about one in three of them also makes an undo case). A generator that
// cannot build a layout cannot find its hole: when a hole is found by hand, add the layout here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
const CASES = Number(process.env.RESET_FUZZ_CASES ?? 28);
const SEED = Number(process.env.RESET_FUZZ_SEED ?? 20261205);
/** The share of seeds that also make an undo case. */
const UNDO_SHARE = 0.3;
/** Seeds that found a hole (by hand or through a mutant of the check) and always run. */
const REGRESSION_SEEDS: number[] = [20261211, 20261216, 20261218, 20261220, 20261223, 20261230, 20261247, 20261254, 20261257, 20261260, 20261277];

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
  return {
    chance: (p: number) => next() < p,
    int,
    pick: <T,>(items: readonly T[]): T => items[int(items.length)]!,
    /** Fisher–Yates on the same generator. */
    shuffle: <T,>(items: readonly T[]): T[] => { const copy = [...items]; for (let i = copy.length - 1; i > 0; i--) { const j = int(i + 1); [copy[i], copy[j]] = [copy[j]!, copy[i]!]; } return copy; },
  };
}
type Random = ReturnType<typeof generator>;

// Names that collide on purpose: file against directory, a link, a submodule, case, and Unicode pairs a file system may fold.
const POOL = ["a", "b", "d", "d/f", "d/g", "d/g/h", "u", "u/p", "u/p/f", "README.md", "readme.md", "l", "l/f", "e/x", "q/r/s/t", "d0/d1/d2/f",
  "sm", "sm/x", "ß", "SS", "ﬁ.txt", "FI.txt", "Σ", "ς", "café.txt", "café.txt"];
type Node = { kind: "file"; data: string; exec: boolean } | { kind: "link"; data: string } | { kind: "gitlink"; data: "A" | "B" };
type Tree = Map<string, Node>;
const parents = (path: string) => { const parts = path.split("/"); return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/")); };
/** Two names a file system may treat as one: case, Unicode form, and the folds of APFS (ß, ﬁ, final sigma). */
const key = (path: string) => path.normalize("NFD").toLowerCase().replace(/ς/g, "σ").replace(/ß/g, "ss").replace(/ﬁ/g, "fi");
const clashes = (a: string, b: string) => { const x = key(a), y = key(b); return x === y || x.startsWith(y + "/") || y.startsWith(x + "/"); };

function fresh(random: Random, path: string): Node {
  if (path === "sm" && random.chance(0.75)) return { kind: "gitlink", data: random.chance(0.5) ? "A" : "B" };
  if (["l", "d", "u", "a"].includes(path) && random.chance(0.25)) return { kind: "link", data: "a" };
  return { kind: "file", data: "c" + random.int(1_000_000), exec: random.chance(0.15) };
}
/** A tree of files, links and submodules whose paths do not clash. With `base`, many paths are the same as there, some changed. */
function tree(random: Random, base?: Tree): Tree {
  const result: Tree = new Map();
  for (const path of random.shuffle(POOL)) {
    const was = base?.get(path);
    const boost = path === "sm" ? 0.3 : 0;
    const wanted = was ? random.chance(0.65 + boost) : random.chance((base ? 0.12 : 0.3) + boost);
    if (!wanted || [...result.keys()].some(other => clashes(path, other))) continue;
    let node: Node;
    if (was && random.chance(0.55)) node = was;
    else if (was?.kind === "file" && random.chance(0.3)) node = { ...was, exec: !was.exec };
    else node = fresh(random, path);
    result.set(path, node);
  }
  return result;
}

/** Names the disk may call the same: the other member of each pair. */
const TWIN: Record<string, string> = { SS: "\u00df", "\u00df": "SS", "FI.txt": "\ufb01.txt", "\ufb01.txt": "FI.txt", "\u03a3": "\u03c2", "\u03c2": "\u03a3",
  "caf\u00e9.txt": "cafe\u0301.txt", "cafe\u0301.txt": "caf\u00e9.txt", "README.md": "readme.md", "readme.md": "README.md" };
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** A repository whose two commits are the pointers of the submodules (A, then B): a submodule is a clone checked out at one of them. */
let pointers: { repo: string; A: string; B: string };
function makePointers(parent: string) {
  const repo = join(parent, "pointer-repo");
  run(parent, "init", "-q", "-b", "main", repo);
  const commit = (text: string) => { writeFileSync(join(repo, "f.txt"), text); run(repo, "add", "-A"); run(repo, "-c", "user.name=P", "-c", "user.email=p@example.invalid", "commit", "-qm", text); return run(repo, "rev-parse", "HEAD"); };
  const A = commit("pointer A\n");
  const B = commit("pointer B\n");
  pointers = { repo, A, B };
}
const lstatOrNull = (path: string) => { try { return lstatSync(path); } catch { return null; } };
const put = (root: string, path: string, node: Node) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  if (node.kind === "link") symlinkSync(node.data, join(root, path));
  else if (node.kind === "gitlink") {
    // A submodule at its pointer: clean, with the file the pointer's commit has.
    execFileSync("git", ["clone", "-q", "--no-checkout", pointers.repo, join(root, path)], { stdio: "ignore" });
    run(join(root, path), "checkout", "-q", "--detach", node.data === "A" ? pointers.A : pointers.B);
  }
  else { writeFileSync(join(root, path), node.data); chmodSync(join(root, path), node.exec ? 0o755 : 0o644); }
};
const describe = (value: Tree) => [...value].map(([path, node]) => path + (node.kind === "link" ? "->" + node.data : node.kind === "gitlink" ? "[submodule " + node.data + "]" : node.exec ? "[x]" : "")).join(" ") || "(empty)";

/** The two commits as one `git fast-import` stream: no per-file process, no touching the working copy. */
function stream(head: Tree, target: Tree, pointers: Record<string, string>) {
  const out: string[] = [];
  const entries = (value: Tree) => {
    for (const [path, node] of value) {
      if (node.kind === "gitlink") out.push("M 160000 " + pointers[node.data] + " " + path + "\n");
      else out.push("M " + (node.kind === "link" ? "120000" : node.exec ? "100755" : "100644") + " inline " + path + "\ndata " + Buffer.byteLength(node.data) + "\n" + node.data + "\n");
    }
  };
  out.push("commit refs/heads/main\ncommitter T <t@example.invalid> 1700000000 +0000\ndata 4\nhead\n");
  entries(head);
  out.push("\ncommit refs/heads/target\ncommitter T <t@example.invalid> 1700000001 +0000\ndata 6\ntarget\nfrom refs/heads/main\ndeleteall\n");
  entries(target);
  out.push("\n");
  return out.join("");
}

type Seen = { kind: "file" | "link" | "dir"; data: string };
/** Every entry of the working copy outside the top `.git`, folders included; content as a hash with the execute bit, a link as its target. */
function snapshot(root: string): Map<string, Seen> {
  const seen = new Map<string, Seen>();
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative ? relative + "/" + entry.name : entry.name;
      if (path === ".git") continue;
      if (entry.isSymbolicLink()) seen.set(path, { kind: "link", data: readlinkSync(join(root, path)) });
      else if (entry.isDirectory()) { seen.set(path, { kind: "dir", data: "" }); walk(path); }
      else seen.set(path, { kind: "file", data: createHash("sha1").update(readFileSync(join(root, path))).digest("hex") + ((lstatSync(join(root, path)).mode & 0o100) ? "x" : "-") });
    }
  };
  walk("");
  return seen;
}
const same = (a: Map<string, Seen>, b: Map<string, Seen>) => a.size === b.size && [...a].every(([path, entry]) => { const other = b.get(path); return other?.kind === entry.kind && other.data === entry.data; });

type Scenario = { seed: number; head: Tree; target: Tree; ops: string[]; mode: "hard" | "keep"; /** The step an undo case undoes. */ undo?: "switch" | "merge" | "reset" };

function operate(root: string, outside: string, random: Random, scenario: Scenario, most = 6) {
  const names = [...new Set([...POOL, ...scenario.head.keys(), ...scenario.target.keys(), ...[...scenario.head.keys(), ...scenario.target.keys()].flatMap(parents)])];
  const tracked = () => run(root, "ls-files", "-z").split("\0").filter(Boolean);
  const attempt = (description: string, action: () => void) => { try { action(); scenario.ops.push(description); } catch { /* an operation that does not fit this layout is skipped */ } };
  const free = (path: string) => { if (lstatOrNull(join(root, path))) throw new Error("exists"); };
  /** Puts something untracked where a tracked path was: a file where a directory of it was, or a directory where the file was. */
  const shadow = (victim: string, tag: string) => {
    const above = [...parents(victim), victim].find(candidate => !lstatOrNull(join(root, candidate)));
    if (above && random.chance(0.6)) put(root, above, { kind: "file", data: "shadow:" + tag, exec: false });
    else put(root, victim + "/inner", { kind: "file", data: "shadow:" + tag, exec: false });
  };
  const ordinary = (path: string, files: string[]) => { if (!files.includes(path) || lstatSync(join(root, path)).isSymbolicLink() || !lstatSync(join(root, path)).isFile()) throw new Error("not a tracked file"); };
  // Paths that are the same in HEAD and the target: where `git diff HEAD target` says nothing, and the old holes were.
  const shared = [...scenario.head].filter(([path, node]) => JSON.stringify(scenario.target.get(path)) === JSON.stringify(node)).map(([path]) => path);
  const count = random.int(most);
  for (let step = 0; step < count; step++) {
    const path = random.chance(0.05) ? "sm" : random.pick(names);
    const files = tracked();
    const tag = String(random.int(100000));
    const sharedFiles = files.filter(file => shared.includes(file));
    const victim = files.length ? (sharedFiles.length && random.chance(0.6) ? random.pick(sharedFiles) : random.pick(files)) : "";
    switch (random.int(27)) {
      case 0: attempt("untracked file " + path, () => { free(path); put(root, path, { kind: "file", data: "untracked:" + tag, exec: random.chance(0.3) }); }); break;
      case 1: attempt("untracked directory " + path, () => { free(path); put(root, path + "/inner", { kind: "file", data: "untracked:" + tag, exec: false }); }); break;
      case 2: attempt("untracked link " + path, () => { free(path); mkdirSync(dirname(join(root, path)), { recursive: true }); symlinkSync(outside, join(root, path)); }); break;
      case 3: attempt("nested repository " + path, () => { free(path); mkdirSync(join(root, path), { recursive: true }); run(join(root, path), "init", "-q"); writeFileSync(join(root, path, "own.txt"), "nested:" + tag); }); break;
      case 4: attempt("ignored file " + path, () => { if (files.includes(path)) throw new Error("tracked"); free(path); appendFileSync(join(root, ".git", "info", "exclude"), "/" + path + "\n"); put(root, path, { kind: "file", data: "ignored:" + tag, exec: false }); }); break;
      case 5: attempt("git rm " + path, () => { run(root, "rm", "-rq", "--", path); }); break;
      case 6: attempt("git rm --cached " + path, () => { run(root, "rm", "-rq", "--cached", "--", path); }); break;
      case 7: attempt("edit " + path, () => { ordinary(path, files); appendFileSync(join(root, path), "\nedit " + tag); }); break;
      case 8: attempt("delete " + path + " from the working copy", () => { if (!files.includes(path)) throw new Error("not tracked"); rmSync(join(root, path), { recursive: true, force: true }); }); break;
      case 9: attempt("assume-unchanged and edit " + path, () => { ordinary(path, files); run(root, "update-index", "--assume-unchanged", "--", path); appendFileSync(join(root, path), "\nhidden " + tag); }); break;
      case 10: attempt("edit and stage " + path, () => { ordinary(path, files); appendFileSync(join(root, path), "\nstaged " + tag); run(root, "add", "--", path); }); break;
      case 11: case 12: case 20: case 21: case 22: {
        const removeIndex = random.chance(0.5);
        attempt((removeIndex ? "git rm " : "delete ") + victim + ", then something untracked in its place", () => {
          if (!victim) throw new Error("nothing tracked");
          if (removeIndex) run(root, "rm", "-rq", "--", victim); else rmSync(join(root, victim), { recursive: true, force: true });
          shadow(victim, tag);
        });
        break;
      }
      case 13: attempt("skip-worktree " + victim + (random.chance(0.5) ? " and edit" : ""), () => { ordinary(victim, files); run(root, "update-index", "--skip-worktree", "--", victim); if (random.chance(0.5)) appendFileSync(join(root, victim), "\nskipped " + tag); }); break;
      case 14: attempt("assume-unchanged " + victim + ", then deleted and something in its place", () => {
        ordinary(victim, files); run(root, "update-index", "--assume-unchanged", "--", victim);
        rmSync(join(root, victim), { force: true });
        if (random.chance(0.7)) shadow(victim, tag);
      }); break;
      case 15: attempt("git add -N " + path, () => { if (files.includes(path)) throw new Error("tracked"); free(path); put(root, path, { kind: "file", data: "intent:" + tag, exec: false }); run(root, "add", "-N", "--", path); }); break;
      case 16: attempt("untracked empty directory " + path, () => { free(path); mkdirSync(join(root, path), { recursive: true }); }); break;
      case 17: attempt("chmod " + victim, () => { ordinary(victim, files); chmodSync(join(root, victim), lstatSync(join(root, victim)).mode & 0o100 ? 0o644 : 0o755); }); break;
      case 18: attempt("untracked file inside the submodule directory", () => { if (!lstatOrNull(join(root, "sm", ".git"))) throw new Error("no submodule here"); writeFileSync(join(root, "sm", "work.txt"), "work:" + tag); }); break;
      case 23: attempt("edit the tracked file inside the submodule", () => { if (!lstatOrNull(join(root, "sm", "f.txt"))) throw new Error("no submodule here"); appendFileSync(join(root, "sm", "f.txt"), "\nedit " + tag); }); break;
      case 24: attempt("move the submodule to the other pointer", () => {
        if (!lstatOrNull(join(root, "sm", ".git"))) throw new Error("no submodule here");
        run(join(root, "sm"), "checkout", "-q", "--detach", run(join(root, "sm"), "rev-parse", "HEAD") === pointers.A ? pointers.B : pointers.A);
      }); break;
      case 25: case 26: {
        const twinned = files.filter(file => TWIN[file] !== undefined);
        const gone = twinned.length ? random.pick(twinned) : "";
        attempt("delete " + gone + " from the working copy and put an untracked " + (TWIN[gone] ?? "") + " (the same name to the disk) in its place", () => {
          if (!gone) throw new Error("no tracked name with a twin");
          rmSync(join(root, gone), { recursive: true, force: true });
          put(root, TWIN[gone]!, { kind: "file", data: "twin:" + tag, exec: false });
        });
        break;
      }
      default: attempt("edit and stage " + path, () => { ordinary(path, files); appendFileSync(join(root, path), "\nstaged " + tag); run(root, "add", "--", path); }); break;
    }
  }
}

/** The repository of a case: two commits (`main`, `target`), the working copy at `main`, clean. The random stream is the caller's, drawn in this order. */
function layout(seed: number, parent: string, name: string, random: Random) {
  const root = join(parent, name + seed);
  const outside = join(parent, "outside-" + name + seed);
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "outside");
  run(parent, "init", "-q", "-b", "main", root);
  run(root, "config", "user.name", "Fixture");
  run(root, "config", "user.email", "fixture@example.invalid");
  const head = tree(random);
  const scenario: Scenario = { seed, head, target: tree(random, head), ops: [], mode: random.chance(0.8) ? "hard" : "keep" };
  execFileSync("git", ["fast-import", "--quiet"], { cwd: root, input: stream(scenario.head, scenario.target, { A: pointers.A, B: pointers.B }) });
  const headCommit = run(root, "rev-parse", "main");
  const target = run(root, "rev-parse", "target");
  run(root, "read-tree", "main");
  for (const [path, node] of scenario.head) put(root, path, node);
  try { run(root, "update-index", "-q", "--refresh"); } catch { /* a submodule that is not at its pointer is not clean: fine */ }
  return { root, outside, scenario, headCommit, target };
}

/** What the working copy held that must not be lost: untracked and ignored files, and untracked empty directories. */
function precious(root: string) {
  const before = snapshot(root);
  const indexPaths = new Set(run(root, "ls-files", "-z").split("\0").filter(Boolean));
  const untracked = [...before].filter(([path, entry]) => entry.kind !== "dir" && !indexPaths.has(path));
  const emptyDirs = [...before].filter(([path, entry]) => entry.kind === "dir" && !indexPaths.has(path)
    && ![...before.keys()].some(other => other.startsWith(path + "/")) && ![...indexPaths].some(other => other.startsWith(path + "/")));
  return { before, indexPaths, untracked, emptyDirs };
}
function lost(problems: string[], root: string, held: ReturnType<typeof precious>) {
  const after = snapshot(root);
  for (const [path, entry] of held.untracked) {
    const now = after.get(path);
    if (!now) problems.push("LOST untracked or ignored " + entry.kind + " " + path);
    else if (now.kind !== entry.kind || now.data !== entry.data) problems.push("CHANGED untracked or ignored " + path);
  }
  for (const [path] of held.emptyDirs) if (after.get(path)?.kind !== "dir") problems.push("LOST untracked empty directory " + path);
  return after;
}

/**
 * A reflog undo case: HEAD is moved by a switch, a fast-forward merge or a hard reset to the target (the working copy is clean, so
 * Git does it), the same random things are done to the working copy, and the undo of that step is asked for. Same invariant.
 */
async function runUndoCase(seed: number, parent: string): Promise<{ problems: string[]; scenario: Scenario; outcome: string }> {
  const random = generator(seed + 7_000_000);
  const { root, outside, scenario, headCommit } = layout(seed, parent, "u", random);
  const kind = random.pick(["switch", "merge", "reset"] as const);
  scenario.undo = kind;
  try {
    if (kind === "switch") run(root, "switch", "-q", "target");
    else if (kind === "merge") run(root, "merge", "-q", "--ff-only", "target");
    else run(root, "reset", "-q", "--hard", "target");
  } catch { return { problems: [], scenario, outcome: "undo: the step itself was refused by Git" }; }
  // Fewer things than in a reset case: a switch is refused for any change at all, and the case should go through often enough to count.
  if (random.chance(kind === "switch" ? 0.7 : 0.4)) operateQuietly(root, random, scenario); else operate(root, outside, random, scenario, 3);
  const { localGit } = await import("../src/adapters/bb/local-git.ts");
  const held = precious(root);
  const indexBefore = run(root, "ls-files", "-s", "-z");
  const now = run(root, "rev-parse", "HEAD");
  const problems: string[] = [];
  // Half of the merge cases ask the older undo (back to ORIG_HEAD) instead of the reflog's.
  const older = kind === "merge" && random.chance(0.5);
  const top = older ? { id: "", undoable: true, reason: undefined } : (await localGit(root, { kind: "reflog" }).catch((error: Error) => { problems.push("the reflog failed: " + error.message); return null; }))?.reflog?.entries[0];
  if (!top) return { problems, scenario, outcome: "undo: no reflog" };
  if (!top.undoable) return { problems, scenario, outcome: "undo: not undoable (" + top.reason + ")" };
  let refused: string | null = null;
  try { await localGit(root, older ? { kind: "undo", to: headCommit, expected: now } : { kind: "reflogUndo", entry: top.id, expected: now }); } catch (error) { refused = (error as Error).message; }
  const after = snapshot(root);
  if (refused !== null) {
    if (!["UNTRACKED_IN_THE_WAY", "RESET_BLOCKED", "UNDO_REFUSED", ...(older ? ["GIT_REJECTED", "GIT_SEQUENCE_ACTIVE"] : [])].includes(refused)) problems.push("refused with an unexpected code: " + refused);
    if (!same(held.before, after)) problems.push("a refused undo changed the working copy");
    if (run(root, "rev-parse", "HEAD") !== now) problems.push("a refused undo moved HEAD");
    if (run(root, "ls-files", "-s", "-z") !== indexBefore) problems.push("a refused undo changed the index");
    return { problems, scenario, outcome: "undo " + (older ? "merge (older action)" : kind) + ": refused " + refused };
  }
  lost(problems, root, held);
  if (run(root, "rev-parse", "HEAD") !== headCommit) problems.push("HEAD is not where it was before the step");
  return { problems, scenario, outcome: "undo " + (older ? "merge (older action)" : kind) + ": went through" };
}

/**
 * Things that leave `git status` clean (an ignored file or directory, an empty directory, work inside a submodule), so that an undo of a
 * switch, which Git's own care and the plugin's `dirty` refusal otherwise stop at the first change, is still asked for.
 */
function operateQuietly(root: string, random: Random, scenario: Scenario) {
  const names = [...new Set([...POOL, ...scenario.head.keys(), ...scenario.target.keys()])];
  const tracked = new Set(run(root, "ls-files", "-z").split("\0").filter(Boolean));
  // The paths the undo brings back: tracked at `main`, not in the tree the working copy is at now.
  const coming = [...scenario.head.keys()].filter(path => !scenario.target.has(path));
  for (let step = random.int(4) + 1; step > 0; step--) {
    const path = coming.length && random.chance(0.6) ? random.pick(coming) : random.pick(names), tag = String(random.int(100000));
    try {
      if (lstatOrNull(join(root, path)) || tracked.has(path)) continue;
      const kind = random.int(4);
      if (kind === 0) { appendFileSync(join(root, ".git", "info", "exclude"), "/" + path + "\n"); put(root, path, { kind: "file", data: "ignored:" + tag, exec: false }); scenario.ops.push("ignored file " + path); }
      else if (kind === 1) { appendFileSync(join(root, ".git", "info", "exclude"), "/" + path + "/\n"); put(root, path + "/cache.bin", { kind: "file", data: "ignored:" + tag, exec: false }); scenario.ops.push("ignored directory " + path); }
      else if (kind === 2) { mkdirSync(join(root, path), { recursive: true }); scenario.ops.push("empty directory " + path); }
      else if (lstatOrNull(join(root, "sm", ".git"))) { writeFileSync(join(root, "sm", "work.txt"), "work:" + tag); scenario.ops.push("work inside the submodule"); }
    } catch { /* does not fit this layout */ }
  }
}

/** Builds the layout, resets, and returns what went wrong (an empty list when nothing did). */
async function runCase(seed: number, parent: string): Promise<{ problems: string[]; scenario: Scenario; outcome: string }> {
  const random = generator(seed);
  const { root, outside, scenario, headCommit, target } = layout(seed, parent, "w", random);
  operate(root, outside, random, scenario);

  const { localGit } = await import("../src/adapters/bb/local-git.ts");
  const held = precious(root);
  const { before, indexPaths } = held;
  const indexBefore = run(root, "ls-files", "-s", "-z");
  const skipped = new Set(run(root, "ls-files", "-v", "-z").split("\0").filter(record => record[0] === "S" || record[0] === "s").map(record => record.slice(2)));
  const problems: string[] = [];
  let outcome = "went through";
  const preview = await localGit(root, { kind: "resetPreview", target, mode: scenario.mode }).catch((error: Error) => { problems.push("the preview failed: " + error.message); return null; });
  if (!preview) return { problems, scenario, outcome: "preview failed" };
  let refused: string | null = null;
  try {
    await localGit(root, { kind: "reset", target, mode: scenario.mode, expected: headCommit, state: preview.resetPreview!.state });
  } catch (error) { refused = (error as Error).message; }
  const after = snapshot(root);
  if (refused !== null) {
    outcome = "refused " + refused;
    if (!["UNTRACKED_IN_THE_WAY", "RESET_BLOCKED"].includes(refused)) problems.push("refused with an unexpected code: " + refused);
    if (!same(before, after)) problems.push("a refused reset changed the working copy");
    if (run(root, "rev-parse", "HEAD") !== headCommit) problems.push("a refused reset moved HEAD");
    if (run(root, "ls-files", "-s", "-z") !== indexBefore) problems.push("a refused reset changed the index");
    return { problems, scenario, outcome };
  }
  lost(problems, root, held);
  if (run(root, "rev-parse", "HEAD") !== target) problems.push("HEAD is not the target");
  if (scenario.mode === "hard") {
    for (const [path, node] of scenario.target) {
      if (skipped.has(path)) continue;
      const now = after.get(path);
      if (node.kind === "gitlink") { if (now?.kind !== "dir") problems.push("submodule " + path + " is not a directory"); continue; }
      const expected = node.kind === "link" ? { kind: "link", data: node.data } : { kind: "file", data: createHash("sha1").update(node.data).digest("hex") + (node.exec ? "x" : "-") };
      if (!now || now.kind !== expected.kind || now.data !== expected.data) problems.push("tracked file " + path + " is not the target's");
    }
    const listed = run(root, "ls-files", "-s", "-z").split("\0").filter(Boolean).map(record => { const [mode, oid] = record.split(/[ \t]/); return mode + " " + oid + " " + record.slice(record.indexOf("\t") + 1); }).sort();
    const wanted = run(root, "ls-tree", "-r", "-z", target).split("\0").filter(Boolean).map(record => { const [mode, , oid] = record.split(/[ \t]/); return mode + " " + oid + " " + record.slice(record.indexOf("\t") + 1); }).sort();
    if (JSON.stringify(listed) !== JSON.stringify(wanted)) problems.push("the index is not the target's tree");
  }
  return { problems, scenario, outcome };
}

test("a reset that goes through never loses an untracked or ignored file; a refused one changes nothing", async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "git-reset-invariant-")));
  makePointers(parent);
  const started = performance.now();
  const failures: string[] = [];
  const outcomes = new Map<string, number>();
  const seeds = [...new Set([...REGRESSION_SEEDS, ...Array.from({ length: CASES }, (_, index) => SEED + index)])];
  try {
    for (const seed of seeds) {
      // Every seed makes a reset case; about one in three also an undo case (its own random stream, so a seed's reset case never changes).
      const cases = [() => runCase(seed, parent), ...(generator(seed ^ 0x9e3779b9).chance(UNDO_SHARE) ? [() => runUndoCase(seed, parent)] : [])];
      for (const make of cases) {
        const { problems, scenario, outcome } = await make();
        outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
        if (problems.length) failures.push("seed " + seed + " (" + (scenario.undo ? "undo of a " + scenario.undo : scenario.mode) + ")\n  head:   " + describe(scenario.head) + "\n  target: " + describe(scenario.target)
          + "\n  then:   " + (scenario.ops.join("; ") || "(nothing)") + "\n  " + problems.join("\n  "));
      }
      for (const name of ["w", "u"]) rmSync(join(parent, name + seed), { recursive: true, force: true });
    }
  } finally { rmSync(parent, { recursive: true, force: true }); }
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  console.log("reset invariant: " + seeds.length + " seeds (" + REGRESSION_SEEDS.length + " regression seeds, " + CASES + " from seed " + SEED + ") in " + seconds + " s; " + [...outcomes].map(([name, value]) => value + " " + name).join(", "));
  assert.equal(failures.length, 0, failures.length + " of " + seeds.length + " cases broke the invariant (RESET_FUZZ_SEED replays):\n" + failures.slice(0, 8).join("\n"));
});
