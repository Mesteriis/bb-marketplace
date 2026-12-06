import test from "node:test";
import assert from "node:assert/strict";
import { agentBlamePage, blameLimits, cleanName, fileRevisionOf, filePathProblem, fileLogFormat, limitBlame, parseBlame, parseFileLog, type FileBlame } from "../src/core/history/file.ts";

const H1 = "a".repeat(40), H2 = "b".repeat(40), H3 = "c".repeat(40);
const record = (hash: string, subject: string, parents = "", status: string[] = []) =>
  [hash, parents, "Ann", "ann@example.invalid", "2026-12-01T10:00:00+00:00", subject].join("\0") + "\0\0" + (status.length ? "\n" + status.join("\0") + "\0" : "");

test("a path is accepted only as a plain relative path inside the repository", () => {
  for (const good of ["a.txt", "dir/a b.txt", "-lead.txt", "dir/ü файл.txt", "we\"ird'.txt", "dir/.gitignore", "a..b"]) {
    assert.equal(filePathProblem(good), null, good);
  }
  const bad: [string, string][] = [
    ["", "empty"], ["/etc/passwd", "absolute"], ["../x", "outside"], ["a/../../x", "outside"], ["a/./b", "dot"], ["a//b", "empty-part"],
    ["a/", "empty-part"], [".git/config", "git"], ["x/.GIT/hooks", "git"], ["a\0b", "control"], ["a\nb", "control"], ["a\rb", "control"],
    ["a\u0007b", "control"], ["a\u202eb", "control"], ["x".repeat(4097), "long"], ["C:\\x", "backslash"],
  ];
  for (const [path, why] of bad) assert.notEqual(filePathProblem(path), null, JSON.stringify(path) + " " + why);
});

test("untrusted names are made visible, stripped of quotes and cut at the limit", () => {
  assert.equal(cleanName("a\u202eb\u0007\n\"q\"", 200), "aU+202EbU+0007U+000Aq");
  assert.equal(cleanName("x".repeat(250), 200), "x".repeat(199) + "…");
  assert.equal(cleanName("ab", 200), "ab");
  // The cut falls between code points, never inside a surrogate pair.
  assert.equal(cleanName("😀".repeat(5), 3), "😀😀…");
});

test("the file log is read by position: status, rename and merge records, and a subject that forges a record", () => {
  assert.match(fileLogFormat, /%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00/);
  const raw = record(H1, "third", H2, ["R100", "old.txt", "new.txt"]) + record(H2, "second\u001e" + H3, H3 + " " + H1, []) + record(H3, "first", "", ["A", "old.txt"]);
  const page = parseFileLog(raw, {path: "new.txt", limit: 10, truncated: false});
  assert.deepEqual(page.entries.map(entry => [entry.hash, entry.status, entry.path, entry.previousPath ?? null, entry.parents.length]), [
    [H1, "renamed", "new.txt", "old.txt", 1],
    [H2, "unknown", "old.txt", null, 2],
    [H3, "added", "old.txt", null, 0],
  ]);
  assert.equal(page.entries[1].subject, "second" + "U+001E" + H3);
  assert.equal(page.more, false);
  assert.equal(page.entries[0].short, "a".repeat(7));
  assert.equal(page.entries[0].exact, true);
});

test("past the limit the page says more follows; a cut output drops its last, unfinished record", () => {
  const raw = record(H1, "one", "", ["M", "f"]) + record(H2, "two", "", ["M", "f"]) + record(H3, "three", "", ["M", "f"]);
  const limited = parseFileLog(raw, {path: "f", limit: 2, truncated: false});
  assert.deepEqual({n: limited.entries.length, more: limited.more, truncated: limited.truncated}, {n: 2, more: true, truncated: false});
  const cut = parseFileLog(raw.slice(0, raw.length - 6), {path: "f", limit: 10, truncated: true});
  assert.deepEqual({n: cut.entries.length, more: cut.more, truncated: cut.truncated}, {n: 2, more: true, truncated: true});
});

test("a hostile subject is cleaned and cut; a path that cleaning changed is not offered for a patch", () => {
  const raw = record(H1, "x\u202e\n".repeat(5000), "", ["M", "we\u202eird.txt"]);
  const [entry] = parseFileLog(raw, {path: "we\u202eird.txt", limit: 10, truncated: false}).entries;
  assert.ok(entry.subject.length <= 200);
  assert.ok(!/[\u202e\n]/.test(entry.subject));
  assert.deepEqual({path: entry.path, exact: entry.exact}, {path: "weU+202Eird.txt", exact: false});
});

const blameRaw = [
  `${H1} 1 1 2`, "author Ann", "author-mail <ann@example.invalid>", "author-time 1796536781", "author-tz +0100", "committer Ann", "summary first\u202e one", "filename old.txt", "\tline one",
  `${H1} 2 2`, "\tline two",
  `${H2} 1 3 1`, "author Bob", "author-mail <bob@example.invalid>", "author-time 1796540000", "author-tz -0530", "summary second", "previous " + H1 + " old.txt", "filename new.txt", "\t" + `${H3} 9 9 9`,
  `${H1} 3 4 1`, "\tline four",
  `${H1} 5 5 1`, "\tline five",
].join("\n") + "\n";

test("blame is read as ranges of lines per commit with the commit's data; line text is not kept", () => {
  const result = parseBlame(blameRaw);
  assert.deepEqual(result.ranges, [
    {hash: H1, line: 1, lines: 2, origLine: 1},
    {hash: H2, line: 3, lines: 1, origLine: 1},
    {hash: H1, line: 4, lines: 1, origLine: 3},
    {hash: H1, line: 5, lines: 1, origLine: 5},
  ]);
  assert.equal(result.lines, 5);
  assert.deepEqual(result.commits[H1], {short: "a".repeat(7), authorName: "Ann", authorEmail: "ann@example.invalid", date: "2026-12-06T06:59:41+01:00", subject: "first" + "U+202E" + " one", path: "old.txt"});
  assert.equal(result.commits[H2].date, "2026-12-06T01:23:20-05:30");
  assert.equal(JSON.stringify(result).includes("line one"), false);
  assert.equal(JSON.stringify(result).includes(`${H3} 9 9 9`), false);
});

test("exact follows the raw path: a quote mark in a plain name keeps it openable and the path is the real one", () => {
  const raw = record(H1, "x", "", ["M", "q\"t'.txt"]) + record(H2, "y", "", ["M", "we\u202eird.txt"]);
  const [quoted, odd] = parseFileLog(raw, {path: "q\"t'.txt", limit: 10, truncated: false}).entries;
  assert.deepEqual([quoted.path, quoted.exact], ["q\"t'.txt", true]);
  assert.deepEqual([odd.path, odd.exact], ["weU+202Eird.txt", false]);
});

test("a cut output with no whole record gives an empty page that says it was cut and does not ask for more", () => {
  const page = parseFileLog("", {path: "f", limit: 10, truncated: true});
  assert.deepEqual({n: page.entries.length, more: page.more, truncated: page.truncated}, {n: 0, more: false, truncated: true});
  const half = parseFileLog(H1 + "\0" + "x".repeat(50), {path: "f", limit: 10, truncated: true});
  assert.deepEqual({n: half.entries.length, more: half.more, truncated: half.truncated}, {n: 0, more: false, truncated: true});
});

test("a blame file name in Git's C quoting is decoded before it is cleaned", () => {
  const raw = [`${H1} 1 1 1`, "author Ann", "author-mail <a@example.invalid>", "author-time 1796536781", "author-tz +0000", "summary s",
    'filename "q\\"t\\303\\274.txt"', "\tx"].join("\n") + "\n";
  assert.equal(parseBlame(raw).commits[H1].path, 'q"tü.txt');
  assert.equal(parseBlame(raw.replace('q\\"t\\303', 'q\\"t\\\\x27\\303')).commits[H1].path, "qt\\x27ü.txt");
  const control = raw.replace('q\\"t\\303\\274.txt', 'a\\tb\\nc\\\\.txt');
  assert.equal(parseBlame(control).commits[H1].path, "aU+0009bU+000Ac\\.txt");
  assert.equal(parseBlame(raw.replace(/filename .*/, "filename plain name.txt")).commits[H1].path, "plain name.txt");
});

const big = (count: number, word = "x"): FileBlame => {
  const hashOf = (n: number) => n.toString(16).padStart(40, "0");
  const commits: FileBlame["commits"] = {};
  const ranges: FileBlame["ranges"] = [];
  for (let n = 1; n <= count; n++) {
    ranges.push({hash: hashOf(n), line: n, lines: 1, origLine: n});
    commits[hashOf(n)] = {short: hashOf(n).slice(0, 7), authorName: word.repeat(200), authorEmail: word.repeat(254), date: "2026-12-06T06:59:41+01:00",
      subject: word.repeat(200), path: word.repeat(4096)};
  }
  return {path: "f.txt", revision: hashOf(count), ranges, commits, lines: count, truncated: false};
};

test("a blame over the runs ceiling keeps the first runs and only their commits, and says it was cut", () => {
  const all = big(blameLimits.runs + 5);
  const cut = limitBlame(all);
  assert.deepEqual([cut.ranges.length, Object.keys(cut.commits).length, cut.truncated, cut.lines], [blameLimits.runs, blameLimits.runs, true, blameLimits.runs + 5]);
  assert.equal(cut.ranges[0].line, 1);
  const whole = limitBlame(big(10));
  assert.deepEqual([whole.ranges.length, Object.keys(whole.commits).length, whole.truncated], [10, 10, false]);
});

test("the answer to an agent is bounded: 150 runs and only their commits, at most 300 KB in the worst case", () => {
  for (const word of ["x", "😀"]) {
    const worst = limitBlame(big(blameLimits.lines, word));
    const page = agentBlamePage(worst, 0);
    assert.equal(page.ranges.length, 150);
    assert.equal(Object.keys(page.commits).length, 150);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 300_000, word + " " + Buffer.byteLength(JSON.stringify(page)));
    assert.equal(page.nextRangeOffset, 150);
  }
  const last = agentBlamePage(limitBlame(big(450)), 400);
  assert.deepEqual([last.ranges.length, last.nextRangeOffset, Object.keys(last.commits).length], [50, null, 50]);
  assert.equal(JSON.stringify(agentBlamePage(big(3), 0)).includes("@"), false);
});

test("a revision for the file reads is the commit of the card, or HEAD when there is none", () => {
  assert.equal(fileRevisionOf("a".repeat(40)), "a".repeat(40));
  assert.equal(fileRevisionOf("b".repeat(64)), "b".repeat(64));
  for (const none of [null, "", "HEAD", "main", "abc1234", "A".repeat(40)]) assert.equal(fileRevisionOf(none), undefined, String(none));
});
