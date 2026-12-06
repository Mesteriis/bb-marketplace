import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileBlame, fileHistory, fileReadLimits } from "../src/adapters/bb/file-history-git.ts";
import { filePath } from "../src/adapters/bb/local-git.ts";
import { gitRunner } from "../src/adapters/bb/git-process.ts";

function repository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "filehist-")));
  const run = (args: string[], env: Record<string, string> = {}) => execFileSync("git", args, {cwd: root, encoding: "utf8", env: {...process.env, ...env}}).trim();
  const git = (...args: string[]) => run(args);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  const commit = (message: string, who = "Fixture") => run(["commit", "-qa", "--allow-empty", "-m", message, "--author", who + " <" + who.toLowerCase() + "@example.invalid>"]);
  const context = () => ({git: gitRunner(root), root, filePath: (path: string) => filePath(root, path)});
  return {root, git, commit, context, write: (path: string, text: string | Buffer) => { mkdirSync(join(root, path, ".."), {recursive: true}); writeFileSync(join(root, path), text); },
    done: () => rmSync(root, {recursive: true, force: true})};
}
const history = (r: ReturnType<typeof repository>, path: string, extra: {revision?: string; offset?: number; limit?: number} = {}) =>
  fileHistory(r.context(), {path, offset: 0, limit: 100, ...extra});
const code = async (promise: Promise<unknown>) => promise.then(() => "no error", (error: Error) => error.message);

test("the history follows a rename, shows a delete and a re-add, newest first", async () => {
  const r = repository();
  try {
    r.write("a.txt", "1\n"); r.git("add", "."); r.commit("first");
    r.git("mv", "a.txt", "b c.txt"); r.commit("rename");
    r.write("b c.txt", "1\n2\n"); r.commit("edit");
    r.git("rm", "-q", "b c.txt"); r.commit("delete");
    r.write("b c.txt", "again\n"); r.git("add", "."); r.commit("re-add");
    const page = await history(r, "b c.txt");
    assert.deepEqual(page.entries.map(entry => [entry.subject, entry.status, entry.path, entry.previousPath ?? null]), [
      ["re-add", "added", "b c.txt", null], ["delete", "deleted", "b c.txt", null], ["edit", "modified", "b c.txt", null],
      ["rename", "renamed", "b c.txt", "a.txt"], ["first", "added", "a.txt", null],
    ]);
    assert.deepEqual({more: page.more, truncated: page.truncated, offset: page.offset, revision: page.revision, path: page.path},
      {more: false, truncated: false, offset: 0, revision: r.git("rev-parse", "HEAD"), path: "b c.txt"});
    assert.equal(page.entries[0].hash.length, 40);
    assert.equal(page.entries[0].short, page.entries[0].hash.slice(0, 7));
    assert.equal(page.entries[0].authorName, "Fixture");
    assert.equal(page.entries[0].authorEmail, "fixture@example.invalid");
    assert.match(page.entries[0].date, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.equal(page.entries[0].exact, true);
  } finally { r.done(); }
});

test("pages by offset and limit say whether more follows", async () => {
  const r = repository();
  try {
    r.write("f.txt", "0\n"); r.git("add", "."); r.commit("c0");
    for (let n = 1; n < 7; n++) { r.write("f.txt", n + "\n"); r.commit("c" + n); }
    const first = await history(r, "f.txt", {limit: 3});
    assert.deepEqual([first.entries.map(e => e.subject), first.more], [["c6", "c5", "c4"], true]);
    const second = await history(r, "f.txt", {limit: 3, offset: 3});
    assert.deepEqual([second.entries.map(e => e.subject), second.more, second.offset], [["c3", "c2", "c1"], true, 3]);
    const last = await history(r, "f.txt", {limit: 3, offset: 6});
    assert.deepEqual([last.entries.map(e => e.subject), last.more], [["c0"], false]);
    assert.equal(await code(history(r, "f.txt", {limit: 101})), "INVALID_INPUT");
    assert.equal(await code(history(r, "f.txt", {limit: 0})), "INVALID_INPUT");
    assert.equal(await code(history(r, "f.txt", {offset: 10_001})), "INVALID_INPUT");
    assert.equal(await code(history(r, "f.txt", {offset: -1})), "INVALID_INPUT");
  } finally { r.done(); }
});

test("an untracked file, a missing file and a repository without a commit have an empty history, not an error", async () => {
  const r = repository();
  try {
    r.write("draft.txt", "x\n");
    assert.deepEqual(await history(r, "draft.txt"), {path: "draft.txt", revision: null, entries: [], offset: 0, more: false, truncated: false});
    r.write("a.txt", "1\n"); r.git("add", "a.txt"); r.commit("first");
    const page = await history(r, "draft.txt");
    assert.deepEqual([page.entries, page.more, page.revision], [[], false, r.git("rev-parse", "HEAD")]);
    assert.deepEqual((await history(r, "no/such/file")).entries, []);
  } finally { r.done(); }
});

test("paths with spaces, unicode, a leading dash and quote marks are read literally", async () => {
  const r = repository();
  try {
    const names = ["sp ace.txt", "дир/файл ü.txt", "--output=pwned", "-n", "q\"uote'.txt", ":(glob)odd.txt", "*.txt"];
    for (const name of names) { r.write(name, name + "\n"); }
    r.git("add", "-A", "--", "."); r.commit("all");
    r.write("*.txt", "changed\n"); r.commit("star");
    for (const name of names) assert.equal((await history(r, name)).entries.length, name === "*.txt" ? 2 : 1, name);
    assert.equal(existsSync(join(r.root, "pwned")), false);
    // A glob or pathspec magic is not expanded: this matches no file, though other files match `*`.
    assert.deepEqual((await history(r, ":(glob)*.txt")).entries, []);
    assert.deepEqual((await history(r, "*.tx")).entries, []);
  } finally { r.done(); }
});

test("a path that is not a plain path inside the repository is refused before Git runs", async () => {
  const r = repository();
  try {
    r.write("a.txt", "1\n"); r.git("add", "."); r.commit("first");
    for (const path of ["", "/etc/passwd", "../a.txt", "x/../../a.txt", "a.txt/", "./a.txt", ".git/config", "a\nb.txt", "a\0b", "a\rb", "a\u202eb"]) {
      assert.equal(await code(history(r, path)), "INVALID_PATH", JSON.stringify(path));
      assert.equal(await code(fileBlame(r.context(), {path})), "INVALID_PATH", JSON.stringify(path));
    }
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
    try {
      writeFileSync(join(outside, "x.txt"), "secret\n");
      symlinkSync(outside, join(r.root, "link"));
      assert.equal(await code(history(r, "link/x.txt")), "INVALID_PATH");
      assert.equal(await code(fileBlame(r.context(), {path: "link/x.txt"})), "INVALID_PATH");
    } finally { rmSync(outside, {recursive: true, force: true}); }
  } finally { r.done(); }
});

test("a revision is HEAD or a full hash; a name is not taken, an unknown hash is not found", async () => {
  const r = repository();
  try {
    r.write("f.txt", "1\n"); r.git("add", "."); r.commit("one");
    const one = r.git("rev-parse", "HEAD");
    r.write("f.txt", "2\n"); r.commit("two");
    r.git("tag", "v1", one);
    assert.deepEqual((await history(r, "f.txt", {revision: one})).entries.map(e => e.subject), ["one"]);
    assert.deepEqual((await history(r, "f.txt", {revision: "HEAD"})).entries.map(e => e.subject), ["two", "one"]);
    for (const bad of ["main", "v1", "HEAD~1", "--all", one.slice(0, 7), "refs/heads/main", "HEAD@{1}"]) {
      assert.equal(await code(history(r, "f.txt", {revision: bad})), "INVALID_INPUT", bad);
      assert.equal(await code(fileBlame(r.context(), {path: "f.txt", revision: bad})), "INVALID_INPUT", bad);
    }
    assert.equal(await code(history(r, "f.txt", {revision: "0".repeat(40)})), "NOT_FOUND");
  } finally { r.done(); }
});

test("history through a merge lists both sides' commits (Git's --follow leaves the merge itself out); hostile subjects, names and a 10 KB subject are cleaned and cut", async () => {
  const r = repository();
  try {
    r.write("f.txt", "1\n"); r.git("add", "."); r.commit("base");
    r.git("switch", "-q", "-c", "side"); r.write("f.txt", "side\n"); r.commit("side change");
    r.git("switch", "-q", "main"); r.write("f.txt", "main\n"); r.commit("main change");
    try { r.git("merge", "side", "-m", "merge side"); } catch { /* conflict is the point */ }
    r.write("f.txt", "resolved\n"); r.git("add", "."); r.commit("merge side");
    r.write("f.txt", "evil\n");
    r.commit("evil\u202e\u0007 \"q\" " + "x".repeat(10_000), "Mallory\u202e\"x");
    const page = await history(r, "f.txt");
    const [evil] = page.entries;
    assert.ok(evil.subject.length <= 200 && evil.subject.endsWith("…"));
    assert.ok(evil.subject.startsWith("evilU+202EU+0007 q xxxx"));
    assert.equal(evil.authorName, "MalloryU+202Ex");
    for (const value of [evil.subject, evil.authorName, evil.authorEmail]) assert.ok(!/[\u202e\u0007"\n]/.test(value), value);
    assert.deepEqual(page.entries.slice(1).map(entry => entry.subject).sort(), ["base", "main change", "side change"]);
    assert.equal(page.entries.slice(1).some(entry => entry.parents.length > 1), false);
  } finally { r.done(); }
});

test("a history larger than Git's output cap is cut at whole records and marked truncated", async () => {
  const r = repository();
  const before = fileReadLimits.history;
  try {
    r.write("f.txt", "0\n"); r.git("add", "."); r.commit("c0");
    for (let n = 1; n < 12; n++) { r.write("f.txt", n + "\n"); r.commit("c" + n + " " + "y".repeat(400)); }
    fileReadLimits.history = 2500;
    const page = await history(r, "f.txt");
    assert.equal(page.truncated, true);
    assert.equal(page.more, true);
    assert.ok(page.entries.length >= 1 && page.entries.length < 12, String(page.entries.length));
    assert.equal(page.entries[0].subject.startsWith("c11 y"), true);
    assert.ok(page.entries.every(entry => /^[0-9a-f]{40}$/.test(entry.hash) && entry.status === "modified"));
  } finally { fileReadLimits.history = before; r.done(); }
});

test("a history of many commits is paged without reading it all (no quadratic work)", async () => {
  const r = repository();
  try {
    r.write("f.txt", "0\n"); r.git("add", "."); r.commit("c0");
    for (let n = 1; n < 150; n++) { r.write("f.txt", n + "\n"); r.commit("c" + n); }
    const page = await history(r, "f.txt", {offset: 20, limit: 100});
    assert.deepEqual([page.entries.length, page.entries[0].subject, page.entries[99].subject, page.more], [100, "c129", "c30", true]);
  } finally { r.done(); }
});

test("blame gives runs of lines per commit with data and no line text, from the commit, not the working copy", async () => {
  const r = repository();
  try {
    r.write("f.txt", "one\ntwo\nthree\n"); r.git("add", "."); r.commit("first", "Ann");
    const first = r.git("rev-parse", "HEAD");
    r.write("f.txt", "one\nTWO\nthree\nfour\n"); r.commit("second \u202e touched", "Bob");
    const second = r.git("rev-parse", "HEAD");
    r.write("f.txt", "uncommitted\n");
    const blame = await fileBlame(r.context(), {path: "f.txt"});
    assert.equal(blame.revision, second);
    assert.equal(blame.lines, 4);
    assert.deepEqual(blame.ranges, [
      {hash: first, line: 1, lines: 1, origLine: 1}, {hash: second, line: 2, lines: 1, origLine: 2},
      {hash: first, line: 3, lines: 1, origLine: 3}, {hash: second, line: 4, lines: 1, origLine: 4},
    ]);
    assert.equal(blame.commits[first].authorName, "Ann");
    assert.equal("authorEmail" in blame.commits[second], false);
    assert.equal(blame.commits[second].subject, "second U+202E touched");
    assert.equal(blame.commits[second].path, undefined);
    assert.equal(JSON.stringify(blame).includes("uncommitted"), false);
    assert.equal(JSON.stringify(blame).includes("three"), false);
    const older = await fileBlame(r.context(), {path: "f.txt", revision: first});
    assert.deepEqual([older.lines, older.ranges.length, older.revision], [3, 1, first]);
  } finally { r.done(); }
});

test("blame refuses what it cannot or should not read: missing, binary, too large, not a plain file", async () => {
  const r = repository();
  try {
    r.write("ok.txt", "x\n");
    r.write("logo.bin", Buffer.from([0x89, 0x50, 0, 1, 2, 0, 0x41]));
    r.write("latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    r.write("big.txt", "a".repeat(2 * 1024 * 1024 + 1));
    r.write("lines.txt", "\n".repeat(20_001));
    r.write("edge.txt", "\n".repeat(20_000));
    r.write("sub/in.txt", "y\n");
    symlinkSync("ok.txt", join(r.root, "ln"));
    r.git("add", "-A", "--", "."); r.commit("all");
    assert.equal(await code(fileBlame(r.context(), {path: "nope.txt"})), "NOT_FOUND");
    assert.equal(await code(fileBlame(r.context(), {path: "logo.bin"})), "BLAME_BINARY");
    assert.equal(await code(fileBlame(r.context(), {path: "latin.txt"})), "BLAME_BINARY");
    assert.equal(await code(fileBlame(r.context(), {path: "big.txt"})), "BLAME_TOO_LARGE");
    assert.equal(await code(fileBlame(r.context(), {path: "lines.txt"})), "BLAME_TOO_LARGE");
    assert.equal(await code(fileBlame(r.context(), {path: "sub"})), "NOT_A_FILE");
    assert.equal(await code(fileBlame(r.context(), {path: "ln"})), "NOT_A_FILE");
    assert.equal((await fileBlame(r.context(), {path: "edge.txt"})).lines, 20_000);
    assert.equal((await fileBlame(r.context(), {path: "sub/in.txt"})).lines, 1);
  } finally { r.done(); }
});

test("a textconv command named in the repository's configuration is never run by blame or log", async () => {
  const r = repository();
  try {
    const marker = join(r.root, "..", "ran-" + Date.now());
    r.write(".gitattributes", "*.txt diff=evil\n");
    r.git("config", "diff.evil.textconv", "touch " + marker + " #");
    r.write("a.txt", "1\n"); r.git("add", "-A", "--", "."); r.commit("first");
    await fileBlame(r.context(), {path: "a.txt"});
    await history(r, "a.txt");
    assert.equal(existsSync(marker), false);
  } finally { r.done(); }
});

test("the agent's and the owner's local actions run both reads and return the same shapes", async () => {
  const { localGit } = await import("../src/adapters/bb/local-git.ts");
  const { gitResult } = await import("../src/core/git.ts");
  const r = repository();
  try {
    r.write("f.txt", "a\nb\n"); r.git("add", "."); r.commit("first");
    const log = await localGit(r.root, {kind: "fileHistory", path: "f.txt"});
    assert.deepEqual(gitResult.parse(log).fileHistory?.entries.map(entry => entry.subject), ["first"]);
    const blame = await localGit(r.root, {kind: "fileBlame", path: "f.txt", revision: "HEAD"});
    assert.deepEqual([gitResult.parse(blame).fileBlame?.lines, blame.fileBlame?.ranges.length], [2, 1]);
    await assert.rejects(localGit(r.root, {kind: "fileBlame", path: "../f.txt"} as never), /./);
  } finally { r.done(); }
});

test("blame reads a path that looks like an option or pathspec magic as the file it names, and only that", async () => {
  const r = repository();
  try {
    const names = ["-n", "--output=pwned", ":(glob)odd.txt", "*.txt", "sp ace/ü.txt"];
    for (const name of names) r.write(name, name + "\n");
    r.write("plain.txt", "p\n");
    r.git("add", "-A", "--", "."); r.commit("all");
    for (const name of names) {
      const blame = await fileBlame(r.context(), {path: name});
      assert.deepEqual([blame.lines, blame.ranges.length, blame.truncated], [1, 1, false], name);
    }
    assert.equal(existsSync(join(r.root, "pwned")), false);
    assert.equal(await code(fileBlame(r.context(), {path: ":(glob)*.txt"})), "NOT_FOUND");
    assert.equal(await code(fileBlame(r.context(), {path: "plain.tx*"})), "NOT_FOUND");
  } finally { r.done(); }
});

test("blame names a commit's path only where the file had another name then", async () => {
  const r = repository();
  try {
    r.write("old name.txt", "one\ntwo\n"); r.git("add", "."); r.commit("first");
    r.git("mv", "old name.txt", "new.txt"); r.write("new.txt", "one\ntwo\nthree\n"); r.commit("rename and add");
    const blame = await fileBlame(r.context(), {path: "new.txt"});
    const paths = blame.ranges.map(range => blame.commits[range.hash].path);
    assert.deepEqual(paths, ["old name.txt", undefined]);
  } finally { r.done(); }
});
