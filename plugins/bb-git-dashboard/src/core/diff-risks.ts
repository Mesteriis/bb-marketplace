// What a diff hides or loosens that a reader should be told about: direction controls (Trojan Source) in a path or in added
// lines, and a test file whose diff takes checks out or switches tests off. Pure functions over text. No I/O.
// Adapted from lib/hidden-bidi.ts and lib/test-weakening.ts of bb-plugin-code-review-workspace (MIT); see THIRD_PARTY_NOTICES.md.
import { bidiIndex } from "./bidi.ts";
import { newPath, unquote } from "./commit-check.ts";
import { plain } from "./pr-watch.ts";

/** Positions of a hit kept to explain the mark; the count covers all of them. */
export const MAX_BIDI_POSITIONS = 5;
/** A line longer than this is not analysed for test weakening (test code lines are not that long); direction controls are looked for in every line. */
export const MAX_ANALYSED_LINE = 4000;

export type BidiPosition = {where: "path"; column: number; char: string} | {where: "line"; line: number; column: number; char: string};
/** `count`: the places with a control (the path counts once, each added line once); `positions`: the first few, columns counted in UTF-16 units from 1. */
export type BidiHit = {count: number; positions: BidiPosition[]};

export { bidiIndex, isBidiControl } from "./bidi.ts";

const visible = (code: number) => "U+" + code.toString(16).toUpperCase().padStart(4, "0");

export type ChangeLine = {kind: "+" | "-"; text: string; /** The line number on the new side for an added line, on the old side for a removed one. */ line: number};
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * The added and removed lines of one file's patch, in order. A hunk ends when both counts of its header are used up, so a removed line
 * that starts with `--` (or an added one with `++`) is a line, not a header. Header lines of git and of the patch are skipped.
 */
export function* changeLines(patch: string): Generator<ChangeLine> {
  let oldLine = 0, newLine = 0, oldLeft = 0, newLeft = 0;
  let start = 0;
  while (start <= patch.length) {
    let end = patch.indexOf("\n", start);
    if (end < 0) end = patch.length;
    let line = patch.slice(start, end);
    start = end + 1;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (oldLeft > 0 || newLeft > 0) {
      const marker = line[0];
      if (marker === " " || (marker === undefined && line === "")) { oldLine++; newLine++; oldLeft--; newLeft--; continue; }
      if (marker === "-") { yield {kind: "-", text: line.slice(1), line: oldLine++}; oldLeft--; continue; }
      if (marker === "+") { yield {kind: "+", text: line.slice(1), line: newLine++}; newLeft--; continue; }
      if (marker === "\\") continue;
      oldLeft = newLeft = 0;
    }
    const header = HUNK.exec(line);
    if (!header) continue;
    oldLine = Number(header[1]); oldLeft = header[2] === undefined ? 1 : Number(header[2]);
    newLine = Number(header[3]); newLeft = header[4] === undefined ? 1 : Number(header[4]);
  }
}

/** Direction controls in a file's path or in the lines its diff adds; null when there are none. Removed and context lines are not looked at. */
export function hasHiddenBidi(path: string, patch: string): BidiHit | null {
  let count = 0;
  const positions: BidiPosition[] = [];
  const pathAt = bidiIndex(path);
  if (pathAt >= 0) { count++; positions.push({where: "path", column: pathAt + 1, char: visible(path.charCodeAt(pathAt))}); }
  for (const row of changeLines(patch)) {
    if (row.kind !== "+") continue;
    const at = bidiIndex(row.text);
    if (at < 0) continue;
    count++;
    if (positions.length < MAX_BIDI_POSITIONS) positions.push({where: "line", line: row.line, column: at + 1, char: visible(row.text.charCodeAt(at))});
  }
  return count ? {count, positions} : null;
}

// ——— test files ———————————————————————————————————————————————————————————————

const TEST_DIRECTORY = /(?:^|\/)(?:__tests__|tests?|specs?)\//;
const TEST_NAME = [
  /\.(?:test|spec|cy|e2e-spec)\.[^./]+$/,                              // a.test.ts, a.spec.js, a.cy.ts, app.e2e-spec.ts
  /(?:^|\/)test_[^/]+\.py$/, /_test\.(?:py|go|rb|rs|exs?|dart|cc|cpp|c)$/, // test_a.py, a_test.go
  /_spec\.(?:rb|exs?)$/,                                               // a_spec.rb
  /[A-Za-z0-9_]Tests?\.(?:java|kt|kts|scala|cs|swift|php|groovy)$/,    // UserTest.java, UserTests.swift
];
/** The extensions of code: a file in a test directory with another one (notes, data, snapshots) holds no test code. */
const CODE_EXTENSION = /\.(?:[cm]?[jt]sx?|vue|svelte|py|go|rb|rs|java|kts?|scala|cs|swift|php|groovy|exs?|dart|c|cc|cpp|h|hpp|mm?|lua|pl|r|sh)$/;
/** Whether a path names a test file: a code file by a directory or a name pattern. Patterns, not a reading of the file: see CONTRACTS.md. */
export const isTestPath = (path: string) => CODE_EXTENSION.test(path) && (TEST_DIRECTORY.test(path) || TEST_NAME.some(pattern => pattern.test(path)));

/** Quoted text of one line made empty (`"abc"` → `""`), so a word inside a string is not read as code. One pass; an unclosed quote runs to the end of the line. */
function withoutStrings(text: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) { quote = ""; out += char; }
      continue;
    }
    out += char;
    if (char === "\"" || char === "'" || char === "`") quote = char;
  }
  return out;
}

/** A comment line: `//`, `/*`, a block comment's ` *`, `--`; and `#` only in languages where it starts a comment (not in JS or Java, where `#field` is code). */
const COMMENT = /^\s*(?:\/\/|\/\*|\*(?!\w)|--(?!\w))/;
const HASH_COMMENT = /^\s*#/;
const HASH_LANGUAGE = /\.(?:py|rb|sh|bash|zsh|ya?ml|toml|pl|r|exs?|ps1|mk)$/;
// expect(…), assert(…), assertEqual(…), Assert.x(…), assert!(…), Python's `assert x`, .should, Go's t.Error and t.Fatal, XCTAssert….
const ASSERTION = /\bexpect\s*\(|\b[Aa]ssert\w*(?:\.\w+)*!?\s*\(|^\s*assert\s+[^=\s]|\.should\b|\bt\.(?:Errorf?|Fatalf?|Fail(?:Now)?)\s*\(|\bXCTAssert\w*\s*\(|\brequire\.\w+\s*\(/;
// .skip and .only on a test function, this.skip(), xit, xdescribe, xtest, @Disabled, @Ignore, pytest.mark.skip, pytest.skip(, unittest.skip, Rust's #[ignore], Go's t.Skip.
const SKIP = /\b(?:it|test|describe|context|suite|specify)\.(?:skip|only)\b|\bthis\.skip\s*\(|\bx(?:it|describe|test)\s*\(|@Disabled\b|@Ignore\b|\bpytest\.(?:mark\.)?skip\b|\bunittest\.skip\w*\b|#\[ignore\b|\bt\.Skip(?:f|Now)?\s*\(/;

export type TestWeakening = {
  /** Lines with a check removed, net of those added: a check that only moved counts nothing. */
  assertionsRemoved: number;
  /** Lines that skip or focus tests added, net of those removed. */
  skipsAdded: number;
};

/** The weakening of a test file's diff, or null for a file that is not a test or whose tests the diff does not weaken. */
export function testWeakening(path: string, patch: string): TestWeakening | null {
  if (!isTestPath(path)) return null;
  let assertions = 0, skips = 0;
  const hash = HASH_LANGUAGE.test(path);
  for (const row of changeLines(patch)) {
    if (row.text.length > MAX_ANALYSED_LINE || COMMENT.test(row.text) || (hash && HASH_COMMENT.test(row.text))) continue;
    const code = withoutStrings(row.text);
    const sign = row.kind === "-" ? 1 : -1;
    if (ASSERTION.test(code)) assertions += sign;
    if (SKIP.test(code)) skips -= sign;
  }
  const weakening = {assertionsRemoved: Math.max(0, assertions), skipsAdded: Math.max(0, skips)};
  return weakening.assertionsRemoved || weakening.skipsAdded ? weakening : null;
}

// ——— both together ———————————————————————————————————————————————————————————

export type FileRisks = {bidi: BidiHit | null; weakening: TestWeakening | null};

/** What a file's diff carries; both null for a clean file. */
export const fileRisks = (path: string, patch: string): FileRisks => ({bidi: hasHiddenBidi(path, patch), weakening: testWeakening(path, patch)});

const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");

/** The weakening in words for a label and a mark: "3 assertions removed", "1 skip added" … */
export function weakeningParts({assertionsRemoved, skipsAdded}: TestWeakening) {
  return {assertions: assertionsRemoved ? count(assertionsRemoved, "assertion") : "", skips: skipsAdded ? count(skipsAdded, "skip") : ""};
}

/** For an agent: `risks: hidden-bidi(2); tests-weakened(−3 assertions, 1 skip)`; null when the file has none. Holds no text of the file or its path. */
export function riskMark(risks: FileRisks): string | null {
  const parts: string[] = [];
  if (risks.bidi) parts.push("hidden-bidi(" + risks.bidi.count + ")");
  if (risks.weakening) {
    const {assertionsRemoved, skipsAdded} = risks.weakening;
    parts.push("tests-weakened(" + [assertionsRemoved ? "−" + count(assertionsRemoved, "assertion") : "", skipsAdded ? count(skipsAdded, "skip") : ""].filter(Boolean).join(", ") + ")");
  }
  return parts.length ? "risks: " + parts.join("; ") : null;
}

/** A path as a plain word for an agent: the rule for untrusted text of the pull request watch, and no quote marks or back ticks besides. */
const plainPath = (path: string) => plain(path, 100).replace(/["`]/g, "");

/** The path in a `diff --git` section as git names it: `rename to` (new name), `+++` (new), `---` (old, for a deletion), else the header itself (a binary file, a mode change). */
function sectionPath(section: string): string | null {
  const field = (pattern: RegExp) => pattern.exec(section)?.[1];
  const plain = (name: string) => name.startsWith("\"") && name.endsWith("\"") && name.length > 1 ? unquote(name.slice(1, -1)) : name;
  const renamed = field(/^rename to (.*)$/m);
  if (renamed !== undefined) return plain(renamed);
  const added = field(/^\+\+\+ (.*)$/m);
  if (added !== undefined && added !== "/dev/null") return newPath(added);
  const removed = field(/^--- (.*)$/m);
  if (removed !== undefined && removed !== "/dev/null") { const old = plain(removed.replace(/\t$/, "")); return old.startsWith("a/") ? old.slice(2) : old; }
  const header = /^diff --git (.*)$/m.exec(section)?.[1];
  if (header === undefined) return null;
  if (header.startsWith("\"")) {
    const quoted = /^"((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/.exec(header);
    const name = quoted ? unquote(quoted[2]!) : null;
    return name === null ? null : name.startsWith("b/") ? name.slice(2) : name;
  }
  // `a/P b/P`: the halves are the same path unless the file was renamed (handled above), so split where they are.
  const body = header.startsWith("a/") ? header.slice(2) : header;
  for (let at = body.indexOf(" b/"); at >= 0; at = body.indexOf(" b/", at + 1)) if (body.slice(0, at) === body.slice(at + 3)) return body.slice(0, at);
  const last = header.lastIndexOf(" b/");
  return last >= 0 ? header.slice(last + 3) : null;
}

/**
 * The risks of a whole diff (several files, git's headers): one line per file that has some, `path: risks: …`, at most `limit`. The
 * path is untrusted text and goes through the same cleaning as any quote for an agent. Files are told apart by their `diff --git` headers;
 * a file's path is read from `rename to`, `+++`, `---` or the header, so a binary file, a rename without edits and a deleted file are seen too.
 */
export function risksByFile(diff: string, limit = 50): string[] {
  const lines: string[] = [];
  const starts = [...diff.matchAll(/^diff --git /gm)].map(match => match.index!);
  for (let i = 0; i < starts.length && lines.length < limit; i++) {
    const section = diff.slice(starts[i], starts[i + 1] ?? diff.length);
    const path = sectionPath(section);
    if (path === null) continue;
    const mark = riskMark(fileRisks(path, section));
    if (mark) lines.push(plainPath(path) + ": " + mark);
  }
  return lines;
}

/**
 * What an agent is told about the diff it just read: `risks` as one mark for a single file's diff, or one `path: mark` line per risky
 * file for a diff of several; nothing (an empty object) for a clean diff or an action that returns no diff.
 */
export function agentRisks(action: {kind: string; path?: string}, text: string | undefined): {risks?: string | string[]} {
  if (text === undefined) return {};
  if (action.kind === "diff" && action.path !== undefined) { const mark = riskMark(fileRisks(action.path, text)); return mark ? {risks: mark} : {}; }
  if (action.kind === "compare") { const lines = risksByFile(text); return lines.length ? {risks: lines} : {}; }
  return {};
}
