import { test } from "node:test";
import assert from "node:assert/strict";
import { agentRisks, fileRisks, hasHiddenBidi, isTestPath, riskMark, risksByFile, testWeakening } from "../src/core/diff-risks.ts";

// Direction controls are written as escapes: a literal one in this file would be the very risk the tests look for.
const RLO = "\u202E";
const ISOLATE = "\u2067";
const ALM = "\u061C";
const LRM = "\u200E";

const patchOf = (lines: string[], start = 1) => "@@ -1," + lines.length + " +" + start + "," + lines.length + " @@\n" + lines.join("\n") + "\n";

test("a control in an added line is found with its line, column and visible name", () => {
  const found = hasHiddenBidi("src/a.ts", patchOf([" ok", "+let access = \"user" + RLO + " \";", "+clean"], 10));
  assert.deepEqual(found, {count: 1, positions: [{where: "line", line: 11, column: 19, char: "U+202E"}]});
});

test("the whole set of controls is covered: embeddings, overrides, isolates and the direction marks", () => {
  for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0x061c, 0x200e, 0x200f]) {
    const found = hasHiddenBidi("a.ts", patchOf(["+x" + String.fromCharCode(code) + "y"]));
    assert.equal(found?.count, 1, code.toString(16));
    assert.equal(found?.positions[0]?.char, "U+" + code.toString(16).toUpperCase().padStart(4, "0"));
  }
  // The neighbours of the ranges are ordinary characters.
  for (const code of [0x2029, 0x202f, 0x2065, 0x206a, 0x200d, 0x2010, 0x061b, 0x061d]) {
    assert.equal(hasHiddenBidi("a.ts", patchOf(["+x" + String.fromCharCode(code) + "y"])), null, code.toString(16));
  }
});

test("context and removed lines are not looked at; the path is", () => {
  assert.equal(hasHiddenBidi("a.ts", patchOf([" ctx" + RLO, "-old" + RLO, "+new"])), null);
  const found = hasHiddenBidi("src/ev" + ISOLATE + "il.ts", patchOf(["+plain"]));
  assert.deepEqual(found, {count: 1, positions: [{where: "path", column: 7, char: "U+2067"}]});
});

test("a removed line that starts with dashes and an added line that starts with pluses are read as lines, not as headers", () => {
  const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n--- removed" + RLO + "\n+++ added" + LRM + "\n";
  assert.deepEqual(hasHiddenBidi("a.ts", patch), {count: 1, positions: [{where: "line", line: 1, column: 9, char: "U+200E"}]});
});

test("the count covers every place and the positions are the first five", () => {
  const lines = Array.from({length: 8}, (_, i) => "+l" + i + ALM + ALM);
  const found = hasHiddenBidi("p" + RLO + ".ts", patchOf(lines))!;
  assert.equal(found.count, 9);
  assert.equal(found.positions.length, 5);
  assert.deepEqual(found.positions[0], {where: "path", column: 2, char: "U+202E"});
  assert.deepEqual(found.positions[1], {where: "line", line: 1, column: 3, char: "U+061C"});
});

test("a line of five MiB is read in linear time", () => {
  const long = "+" + "a".repeat(5 * 1024 * 1024) + RLO + "b".repeat(1000);
  const started = performance.now();
  const found = hasHiddenBidi("a.ts", patchOf([long, "+" + "x".repeat(5 * 1024 * 1024)]));
  const took = performance.now() - started;
  assert.equal(found?.positions[0]?.column, 5 * 1024 * 1024 + 1);
  assert.ok(took < 1500, "took " + took + " ms");
});

test("which paths are tests", () => {
  for (const path of ["a.test.ts", "src/a.spec.js", "src/__tests__/a.ts", "tests/a.py", "test/helper.rb", "pkg/test_users.py", "pkg/users_test.py", "pkg/a_test.go",
    "src/main/UserTest.java", "src/UserTests.java", "App/UserTests.swift", "App/UserTest.kt", "spec/models/user_spec.rb", "a.test.tsx", "Sources/T/FooTests.swift"]) assert.ok(isTestPath(path), path);
  for (const path of ["src/latest.ts", "src/contest.ts", "src/testing-guide.md", "src/protest/a.ts", "src/test.ts", "src/attest.py", "Contest.java", "src/index.ts", "src/Latest.java"]) {
    assert.equal(isTestPath(path), false, path);
  }
});

const weakened = (path: string, lines: string[]) => testWeakening(path, patchOf(lines));

test("removed assertions are counted net of added ones: a moved assertion counts nothing", () => {
  assert.deepEqual(weakened("a.test.ts", ["-  expect(a).toBe(1);", "-  expect(b).toBe(2);", "-  assert.equal(c, 3);", "+  expect(a).toBe(1);"]), {assertionsRemoved: 2, skipsAdded: 0});
  assert.equal(weakened("a.test.ts", ["-  expect(a).toBe(1);", "+  expect(a).toBe(1);"]), null);
  assert.equal(weakened("a.test.ts", ["-  expect(a).toBe(1);", "+  expect(a).toBe(1);", "+  expect(b).toBe(1);"]), null);
});

test("added skips and focus are counted net of removed ones", () => {
  const found = weakened("a.test.ts", ["+it.skip('x', () => {});", "+describe.only('y', () => {});", "+xit('z', () => {});", "-it.skip('old', () => {});"]);
  assert.deepEqual(found, {assertionsRemoved: 0, skipsAdded: 2});
});

test("the skips of other languages", () => {
  assert.equal(testWeakening("a/UserTest.java", patchOf(["+@Disabled", "+@Ignore(\"x\")"]))?.skipsAdded, 2);
  assert.equal(testWeakening("t/test_a.py", patchOf(["+@pytest.mark.skip(reason=\"later\")", "+def test_a():"]))?.skipsAdded, 1);
  assert.deepEqual(testWeakening("a_test.go", patchOf(["+\tt.Skip(\"later\")", "-\tt.Errorf(\"bad\")"])), {assertionsRemoved: 1, skipsAdded: 1});
  assert.equal(testWeakening("tests/it.rs", patchOf(["+#[ignore]"]))?.skipsAdded, 1);
});

test("assertions of other languages", () => {
  assert.equal(testWeakening("t/test_a.py", patchOf(["-    assert x == 1", "-    self.assertEqual(a, b)"]))?.assertionsRemoved, 2);
  assert.equal(testWeakening("a_test.go", patchOf(["-\tt.Fatalf(\"bad\")", "-\trequire.NoError(t, err)", "-\tassert.Equal(t, 1, 2)"]))?.assertionsRemoved, 3);
  assert.equal(testWeakening("FooTests.swift", patchOf(["-XCTAssertEqual(a, b)", "-XCTAssertTrue(c)"]))?.assertionsRemoved, 2);
  assert.equal(testWeakening("UserTest.java", patchOf(["-Assert.assertEquals(1, 2);", "-assertThat(x).isTrue();"]))?.assertionsRemoved, 2);
  assert.equal(testWeakening("a.test.ts", patchOf(["-expect(x).should.equal(1);"]))?.assertionsRemoved, 1);
  assert.equal(testWeakening("tests/it.rs", patchOf(["-assert!(x);", "-assert_eq!(a, b);"]))?.assertionsRemoved, 2);
});

test("false positives: comments, strings, names and prose are not assertions or skips", () => {
  assert.equal(weakened("a.test.ts", ["-  // expect(a).toBe(1);", "-  /* assert(x) */", "- * expect(y)", "+  // it.skip('later')", "+  // .only"]), null);
  assert.equal(weakened("t/test_a.py", ["-# assert x == 1", "-    msg = 'assert x'", "+# @pytest.mark.skip"]), null);
  assert.equal(weakened("a.test.ts", ["-  it('expect(a) asserts that b', () => {});", "-  const assertion = 1;", "-  const assertions = [];", "-  log(\"assert(x)\")"]), null);
  assert.equal(weakened("a.test.ts", ["-  const shouldRetry = true;", "-  foo.shouldBe = 1;", "-  const inline = 'the .skip flag';", "+  const skipped = items.filter(Boolean);", "+  const result = stream.only;"]), null);
  assert.equal(weakened("a.test.ts", ["+  const x = observable.skip(1);"]), null);
});

test("a multi-line call counts once, from its opening line", () => {
  assert.deepEqual(weakened("a.test.ts", ["-  expect(", "-    longCall(a, b),", "-  ).toEqual({", "-    a: 1,", "-  });"]), {assertionsRemoved: 1, skipsAdded: 0});
});

test("a file that is not a test, and a test the diff does not weaken, have no result", () => {
  assert.equal(testWeakening("src/main.ts", patchOf(["-expect(a)", "+it.skip('x')"])), null);
  assert.equal(testWeakening("a.test.ts", patchOf(["+expect(a).toBe(1);", " keep"])), null);
});

test("a line of five MiB is skipped by the weakening scan, not analysed", () => {
  const started = performance.now();
  const huge = "-" + "\"".repeat(5 * 1024 * 1024);
  const found = testWeakening("a.test.ts", patchOf([huge, "-expect(a).toBe(1);"]));
  assert.equal(found?.assertionsRemoved, 1);
  assert.ok(performance.now() - started < 1500);
});

test("the mark for an agent: one line, never a path", () => {
  const risks = fileRisks("src/a.test.ts", patchOf(["+x" + RLO, "+x" + RLO, "-expect(a)", "-expect(b)", "-expect(c)", "+it.skip('x')"]));
  assert.equal(riskMark(risks), "risks: hidden-bidi(2); tests-weakened(−3 assertions, 1 skip)");
  assert.equal(riskMark(fileRisks("src/a.ts", patchOf(["+x" + RLO]))), "risks: hidden-bidi(1)");
  assert.equal(riskMark(fileRisks("a.test.ts", patchOf(["-expect(a)"]))), "risks: tests-weakened(−1 assertion)");
  assert.equal(riskMark(fileRisks("a.test.ts", patchOf(["+expect(a)"]))), null);
});

test("a whole diff is split by file and each file has its risks; the path in a line for an agent is plain text", () => {
  const diff = [
    "diff --git a/src/ok.ts b/src/ok.ts", "--- a/src/ok.ts", "+++ b/src/ok.ts", "@@ -1 +1 @@", "-a", "+b",
    "diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1 @@", "-a", "+b" + RLO,
    "diff --git a/t/a.test.ts b/t/a.test.ts", "--- a/t/a.test.ts", "+++ b/t/a.test.ts", "@@ -1 +0,0 @@", "-expect(x)",
    "diff --git a/q\"uo“te" + RLO + ".ts b/q\"uo“te" + RLO + ".ts", "--- a/q.ts", "+++ b/q\"uo“te" + RLO + ".ts", "@@ -1 +1 @@", "-a", "+b",
  ].join("\n") + "\n";
  const lines = risksByFile(diff);
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "src/a.ts: risks: hidden-bidi(1)");
  assert.equal(lines[1], "t/a.test.ts: risks: tests-weakened(−1 assertion)");
  assert.ok(!/["“”`\u202E]/.test(lines[2]!), lines[2]);
  assert.match(lines[2]!, /risks: hidden-bidi\(1\)$/);
});



test("what an agent is told about a diff it read: one mark for a file, lines for several, nothing when clean", () => {
  const one = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b" + RLO + "\n";
  assert.deepEqual(agentRisks({kind: "diff", path: "a.ts"}, one), {risks: "risks: hidden-bidi(1)"});
  assert.deepEqual(agentRisks({kind: "compare"}, one), {risks: ["a.ts: risks: hidden-bidi(1)"]});
  assert.deepEqual(agentRisks({kind: "diff", path: "a.ts"}, "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n"), {});
  assert.deepEqual(agentRisks({kind: "status"}, one), {});
  assert.deepEqual(agentRisks({kind: "diff", path: "a.ts"}, undefined), {});
});

// Review round: paths of renames and binary files, deleted tests, comment rules by language, test paths by extension.
const BIDI = String.fromCharCode(0x202e);

test("a rename without edits and a new binary file with a direction control in the path are marked, the same for a plain file", () => {
  const renamed = ["diff --git a/old.ts b/ev" + BIDI + "il.ts", "similarity index 100%", "rename from old.ts", "rename to ev" + BIDI + "il.ts", ""].join("\n");
  assert.equal(risksByFile(renamed).length, 1);
  assert.match(risksByFile(renamed)[0]!, /risks: hidden-bidi\(1\)$/);
  const binary = ["diff --git a/bin/x" + BIDI + ".dat b/bin/x" + BIDI + ".dat", "new file mode 100644", "index 0000000..1111111", "Binary files /dev/null and b/bin/x" + BIDI + ".dat differ", ""].join("\n");
  assert.equal(risksByFile(binary).length, 1);
  assert.match(risksByFile(binary)[0]!, /risks: hidden-bidi\(1\)$/);
  const quoted = ["diff --git \"a/old.ts\" \"b/q\\342\\200\\256.ts\"", "rename from old.ts", "rename to \"q\\342\\200\\256.ts\"", ""].join("\n");
  assert.equal(risksByFile(quoted).length, 1, "git's octal quoting of U+202E is read");
  const plainFile = ["diff --git a/ok.dat b/ok.dat", "new file mode 100644", "Binary files /dev/null and b/ok.dat differ", ""].join("\n");
  assert.deepEqual(risksByFile(plainFile), []);
  const renameOnly = ["diff --git a/old.ts b/new.ts", "similarity index 100%", "rename from old.ts", "rename to new.ts", ""].join("\n");
  assert.deepEqual(risksByFile(renameOnly), []);
});

test("a risk line for a path with a direction control never holds the character", () => {
  const binary = ["diff --git a/x" + BIDI + ".dat b/x" + BIDI + ".dat", "Binary files a/x" + BIDI + ".dat and b/x" + BIDI + ".dat differ", ""].join("\n");
  assert.ok(!risksByFile(binary)[0]!.includes(BIDI));
});

test("fileRisks marks a path with a direction control even when there is no patch", () => {
  assert.deepEqual(fileRisks("a" + BIDI + ".bin", ""), {bidi: {count: 1, positions: [{where: "path", column: 2, char: "U+202E"}]}, weakening: null});
});

test("a test file deleted as a whole is weakened the same in diff, compare and pull", () => {
  const deleted = ["diff --git a/t/a.test.ts b/t/a.test.ts", "deleted file mode 100644", "--- a/t/a.test.ts", "+++ /dev/null", "@@ -1,2 +0,0 @@", "-expect(a)", "-expect(b)", ""].join("\n");
  const expected = "tests-weakened(−2 assertions)";
  assert.deepEqual(agentRisks({kind: "diff", path: "t/a.test.ts"}, deleted), {risks: "risks: " + expected});
  assert.deepEqual(agentRisks({kind: "compare"}, deleted), {risks: ["t/a.test.ts: risks: " + expected]});
  assert.deepEqual(risksByFile(deleted), ["t/a.test.ts: risks: " + expected]);
});

test("a hash comment is a comment only in languages that have it: a private field of a class is code", () => {
  assert.equal(testWeakening("a.test.ts", patchOf(["-  #check = expect(a).toBe(1);"]))?.assertionsRemoved, 1);
  assert.equal(testWeakening("Foo.test.java", patchOf(["-  # expect(a)"]))?.assertionsRemoved, 1);
  assert.equal(testWeakening("t/test_a.py", patchOf(["-# assert x == 1", "-  # expect(a)"])), null);
  assert.equal(testWeakening("spec/a_spec.rb", patchOf(["-# expect(a).to eq(1)"])), null);
  assert.equal(testWeakening("a.test.ts", patchOf(["-// expect(a)", "-/* expect(b) */"])), null);
});

test("Cypress and Nest end-to-end specs are tests; only code files are, not notes or data in a test directory", () => {
  for (const path of ["cypress/e2e/a.cy.ts", "src/a.cy.js", "test/app.e2e-spec.ts"]) assert.ok(isTestPath(path), path);
  for (const path of ["docs/test/readme.md", "tests/fixtures/data.json", "tests/fixtures/notes.md", "tests/README.md", "src/__tests__/a.snap", "spec/fixtures/a.yml"]) assert.equal(isTestPath(path), false, path);
});

// Review round 3.
test("a renamed path with a direction control shows it as a code point in the mark, cut to 100 characters", () => {
  const renamed = ["diff --git a/old.ts b/ev" + BIDI + "il.ts", "rename from old.ts", "rename to ev" + BIDI + "il.ts", ""].join("\n");
  assert.equal(risksByFile(renamed)[0], "evU+202Eil.ts: risks: hidden-bidi(1)");
  const long = "d".repeat(150) + BIDI + ".ts";
  const line = risksByFile(["diff --git a/o.ts b/" + long, "rename from o.ts", "rename to " + long, ""].join("\n"))[0]!;
  assert.equal(line.split(": risks")[0]!.length, 100);
});

test("PHP has hash comments, and a code extension is read in any case", () => {
  assert.equal(testWeakening("tests/FooTest.php", patchOf(["-# expect(a)"])), null);
  assert.equal(testWeakening("tests/FooTest.php", patchOf(["-expect(a)"]))?.assertionsRemoved, 1);
  assert.ok(isTestPath("tests/a.PY"));
  assert.ok(isTestPath("tests/A.TS"));
  assert.equal(testWeakening("tests/a.R", patchOf(["-# expect(a)"])), null);
  assert.equal(isTestPath("tests/README.MD"), false);
});
