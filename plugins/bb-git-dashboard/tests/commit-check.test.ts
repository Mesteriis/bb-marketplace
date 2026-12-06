import { test } from "node:test";
import assert from "node:assert/strict";
import { LARGE_FILE_BYTES, MAX_SCANNED_LINE, agentCheck, checkHashInput, MAX_SHOWN_FINDINGS, checkSummary, describeFindings, visibleControls, protectedBranchFinding, scanDiff, secretFileRule, shownFindings, uniqueFindings, type Finding } from "../src/core/commit-check.ts";
import { protectedBranchNames } from "../src/core/merge/branches.ts";

// Fixture "secrets" are put together from parts: no literal in this file is a token of a real format.
const aws = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
const ghp = "gh" + "p_" + "a".repeat(36);
const slack = "xo" + "xb-" + "1234567890-abcdefghij";
const stripe = "sk_" + "live_" + "a1b2c3d4e5f6g7h8i9";
const google = "AI" + "za" + "A".repeat(35);
const bot = "123456789" + ":" + "A".repeat(35);
const gitlab = "gl" + "pat-" + "a".repeat(20);
const pem = "-----BEGIN " + "RSA PRIVATE KEY-----";

const diffOf = (path: string, lines: string[]) =>
  ["diff --git a/" + path + " b/" + path, "--- /dev/null", "+++ b/" + path, "@@ -0,0 +1," + lines.length + " @@", ...lines.map(line => "+" + line)].join("\n") + "\n";

test("file names of secrets are recognised, templates are not", () => {
  for (const name of [".env", ".env.local", "a/b/.env.production", "id_rsa", "id_ed25519", "id_ecdsa", "x/cert.pem", "k.key", "s.p12", "s.pfx", "a.keystore", "a.jks", "credentials", ".netrc", "terraform.tfstate"]) {
    assert.ok(secretFileRule(name), name);
  }
  for (const name of [".env.example", ".env.sample", "dir/.env.template", "readme.md", "keys.ts", "environment", "credentials.md", "id_rsa.pub", ".npmrc"]) {
    assert.equal(secretFileRule(name), null, name);
  }
});

test("added lines are scanned for each token format, with path and new line number", () => {
  const lines = ["ok", aws, ghp, slack, stripe, google, bot, gitlab, pem];
  const found = scanDiff(diffOf("src/a.ts", lines));
  assert.deepEqual(found.map(f => [f.path, f.line, f.rule]), [
    ["src/a.ts", 2, "aws-access-key"], ["src/a.ts", 3, "github-token"], ["src/a.ts", 4, "slack-token"], ["src/a.ts", 5, "stripe-key"],
    ["src/a.ts", 6, "google-api-key"], ["src/a.ts", 7, "telegram-bot-token"], ["src/a.ts", 8, "gitlab-token"], ["src/a.ts", 9, "private-key"]]);
  assert.ok(found.every(f => f.kind === "secret"));
});

test("a finding never carries the value", () => {
  const json = JSON.stringify(scanDiff(diffOf("a.ts", [aws, "password = \"hunter2hunter2\""])));
  assert.equal(json.includes(aws), false);
  assert.equal(json.includes("hunter2"), false);
});

test("context and removed lines are not scanned, only added ones, and line numbers follow the hunk", () => {
  const diff = ["diff --git a/f.txt b/f.txt", "--- a/f.txt", "+++ b/f.txt", "@@ -3,2 +10,3 @@ context", " " + aws, "-" + ghp, "+fine", "+" + bot].join("\n") + "\n";
  assert.deepEqual(scanDiff(diff).map(f => [f.line, f.rule]), [[12, "telegram-bot-token"]]);
});

test("assignments of a secret name to a real-looking value are found; placeholders are not", () => {
  const bad = ["password = \"correct-horse-battery\"", "const apiKey = 'abcdef123456789'", "DB_SECRET: \"s3cr3t-value-xyz\"", "api_key = \"abcdefghijk\"", "token=\"zzzzzzzzzzzz1\""];
  assert.equal(scanDiff(diffOf("c.ts", bad)).filter(f => f.rule === "assignment").length, bad.length);
  const fine = ["password = \"changeme\"", "password = \"xxxxxxxxxx\"", "token = \"your-token-here\"", "secret = \"<secret value>\"", "password = \"${PASSWORD_VALUE}\"",
    "token = \"process.env.TOKEN_VALUE\"", "api_key = \"your_api_key_here\"", "password = \"short\"", "password = \"\"", "password = process.env.PASSWORD"];
  assert.deepEqual(scanDiff(diffOf("c.ts", fine)), []);
});

test(".npmrc auth token lines are found unless they read an environment variable", () => {
  const found = scanDiff(diffOf(".npmrc", ["//registry.example.invalid/:_authToken=abcdef0123456789", "//r.example.invalid/:_authToken=${NPM_TOKEN}", "registry=https://r.example.invalid/"]));
  assert.deepEqual(found.map(f => [f.line, f.rule]), [[1, "npmrc-token"]]);
  assert.deepEqual(scanDiff(diffOf("other.txt", ["//registry.example.invalid/:_authToken=abcdef0123456789"])), []);
});

test("a deleted file and a binary file give nothing", () => {
  const deleted = ["diff --git a/x b/x", "deleted file mode 100644", "--- a/x", "+++ /dev/null", "@@ -1 +0,0 @@", "-" + aws].join("\n") + "\n";
  assert.deepEqual(scanDiff(deleted), []);
  assert.deepEqual(scanDiff("diff --git a/b.bin b/b.bin\nBinary files a/b.bin and b/b.bin differ\n"), []);
});

test("the protected names are the main branches, shared with the branch cleanup", () => {
  assert.deepEqual([...protectedBranchNames].sort(), ["develop", "main", "master", "trunk"]);
  assert.deepEqual(protectedBranchFinding("main"), {kind: "protected-branch", rule: "protected-branch", branch: "main"});
  assert.equal(protectedBranchFinding("feature/x"), null);
  assert.equal(protectedBranchFinding(null), null);
});

test("the size limit is 5 MiB", () => { assert.equal(LARGE_FILE_BYTES, 5 * 1024 * 1024); });

test("the summary names each kind once", () => {
  assert.deepEqual(checkSummary([{kind: "secret", rule: "x", path: "a"}, {kind: "secret", rule: "y", path: "b"}, {kind: "large-file", rule: "large-file", path: "c", size: 6e6}]), ["secret", "large-file"]);
});

// Review round: linear scanning, whole-value placeholders, unquoted assignments, quoted paths.
const timed = (name: string, line: string) => test("a long line is scanned fast: " + name, () => {
  const start = performance.now();
  scanDiff(diffOf("big.min.js", [line]));
  const took = performance.now() - start;
  assert.ok(took < 1500, name + " took " + Math.round(took) + " ms");
});
timed("200k letters", "a".repeat(200_000));
timed("token x 20k repeated", ("\"tok" + "en\"").repeat(20_000));
timed("password x 40k without a value", ("pass" + "word").repeat(40_000));
timed("digits", "1".repeat(200_000));
timed("name chars around a key word", "a".repeat(100_000) + "secret" + "b".repeat(100_000));

test("a secret past the first 4096 characters of a line is still found when it is a known token format", () => {
  assert.deepEqual(scanDiff(diffOf("x.js", ["a".repeat(10_000) + " " + aws])).map(f => f.rule), ["aws-access-key"]);
});

test("a placeholder is the whole value: MyExample is a finding, ${DB_PASSWORD} and $VAR are not", () => {
  assert.equal(scanDiff(diffOf("c.ts", ["password = \"MyExample" + "Password1\""])).length, 1);
  assert.equal(scanDiff(diffOf("c.ts", ["password = \"$ecret" + "Value1234\""])).length, 0, "$name is a variable reference");
  assert.equal(scanDiff(diffOf("c.ts", ["password = \"${DB_PASSWORD}\"", "password = \"$DB_PASSWORD_VAR\"", "password = \"examples\"", "password = \"Example\""])).length, 0);
});

test("unquoted assignments: YAML and shell style, in files that are not prose", () => {
  assert.deepEqual(scanDiff(diffOf("ci.yml", ["password: Zk9x" + "Qw3rTy7uIo1p", "PASSWORD=Zk9x" + "Qw3rTy7uIo1p"])).map(f => [f.line, f.rule]), [[1, "assignment"], [2, "assignment"]]);
  assert.deepEqual(scanDiff(diffOf("ci.yml", ["password: ${{ secrets.X }}", "password: required", "password: ${DB_PASSWORD_LONG_NAME}", "token: process.env.SOME_TOKEN_VALUE", "password: this.config.password",
    "password: short1"])), []);
  assert.deepEqual(scanDiff(diffOf("notes.md", ["password: Zk9x" + "Qw3rTy7uIo1p"])), []);
  assert.deepEqual(scanDiff(diffOf("notes.txt", ["PASSWORD=Zk9x" + "Qw3rTy7uIo1p"])), []);
});

test("a quoted path with octal escapes and a path with a space are read right", () => {
  const cyr = "\"b/\\320\\272\\320\\273\\321\\216\\321\\207.ts\"";
  const diff = ["diff --git a/x b/x", "--- /dev/null", "+++ " + cyr, "@@ -0,0 +1 @@", "+" + aws, "diff --git a/a b.txt b/a b.txt", "--- /dev/null", "+++ b/a b.txt\t", "@@ -0,0 +1 @@", "+" + aws].join("\n") + "\n";
  assert.deepEqual(scanDiff(diff).map(f => f.path), ["ключ.ts", "a b.txt"]);
  assert.deepEqual(scanDiff("diff --git a/x b/x\n--- /dev/null\n+++ \"b/t\\tab\\\"q.ts\"\n@@ -0,0 +1 @@\n+" + aws + "\n").map(f => f.path), ["t\tab\"q.ts"]);
});

test("unscanned findings are described without values and named in the summary", () => {
  const list = [{kind: "unscanned", rule: "too-many-files", count: 5} as const, {kind: "unscanned", rule: "diff-truncated", path: "a/b.ts"} as const];
  assert.deepEqual(checkSummary(list), ["unscanned"]);
  assert.equal(describeFindings(list), "unscanned too-many-files (5 files not scanned)\nunscanned diff-truncated a/b.ts (only the first part was scanned)");
});

// Second review round: many findings, a line over the ceiling, narrower unquoted values.
test("20 thousand findings are made unique and cut to the shown ones fast, and the omitted count is exact", () => {
  const many: Finding[] = Array.from({length: 20_000}, (_, i) => ({kind: "secret", rule: "assignment", path: "y.yml", line: i + 1}));
  // The best of five runs: a busy machine slows one run, a quadratic loop slows all of them (many seconds for 20,000 findings).
  let took = Infinity, unique: Finding[] = [], shown = shownFindings([]);
  for (let run = 0; run < 5; run++) {
    const start = performance.now();
    unique = uniqueFindings([...many, ...many]);
    shown = shownFindings(unique);
    took = Math.min(took, performance.now() - start);
  }
  assert.ok(took < 1000, "took " + Math.round(took) + " ms");
  assert.equal(unique.length, 20_000);
  assert.equal(shown.findings.length, MAX_SHOWN_FINDINGS);
  assert.equal(MAX_SHOWN_FINDINGS, 200);
  assert.equal(shown.omitted, 20_000 - 200);
  assert.deepEqual(shown.findings[0], many[0]);
});

test("findings differ by kind, rule, path, line, branch and count", () => {
  const a: Finding = {kind: "secret", rule: "x", path: "a", line: 1};
  assert.equal(uniqueFindings([a, {...a}, {...a, line: 2}, {...a, rule: "y"}, {...a, path: "b"}]).length, 4);
  assert.equal(uniqueFindings([{kind: "unscanned", rule: "too-many-files", count: 2}, {kind: "unscanned", rule: "too-many-files", count: 3}]).length, 2);
});

test("more findings than shown say how many are left, without values", () => {
  const list: Finding[] = Array.from({length: 25}, (_, i) => ({kind: "secret", rule: "assignment", path: "a", line: i + 1}));
  assert.match(describeFindings(list.slice(0, 20), 20, 5), /… and 5 more$/);
  assert.match(describeFindings(list, 20, 5), /… and 10 more$/);
});

test("a line over 1,000,000 characters is not scanned and is said so, with the path and the line", () => {
  const found = scanDiff(diffOf("min.js", ["ok", "a".repeat(1_200_000)]));
  assert.deepEqual(found, [{kind: "unscanned", rule: "line-too-long", path: "min.js", line: 2}]);
  assert.equal(scanDiff(diffOf("min.js", ["a".repeat(1_000_000)])).length, 0);
});

test("unquoted values that are numbers, paths, flags or git hashes are not secrets; a random mix still is", () => {
  const sha1 = "0123456789" + "abcdef0123" + "456789abcd" + "ef01234567";
  const sha256 = sha1 + "89abcdef01" + "23456789ab" + "cdef";
  assert.deepEqual(scanDiff(diffOf("c.ini", ["token_ttl = 86400000000000", "secret_dir = /var/lib/secrets/dir", "secret_dir = ./secrets/dir", "--password-length=minimum-length",
    "password-length: -123456789012"])), []);
  assert.deepEqual(scanDiff(diffOf("c.yml", ["token: aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY"])).map(f => f.rule), ["assignment"]);
  assert.deepEqual(scanDiff(diffOf("c.yml", ["token: " + sha1.toUpperCase().slice(0, 20) + sha1.slice(20)])).map(f => f.rule), ["assignment"], "mixed case is not a hash");
  // The quoted rule is unchanged.
  assert.equal(scanDiff(diffOf("c.ts", ["password = \"86400000000000\"", "token = \"" + sha1 + "\""])).length, 2);
});

test("a 40 or 64 digit hex value after token, secret, password or api_key is a key unless the name says it is a hash", () => {
  const sha1 = "0123456789" + "abcdef0123" + "456789abcd" + "ef01234567";
  const sha256 = sha1 + "89abcdef01" + "23456789ab" + "cdef";
  for (const line of ["token: " + sha256, "API_KEY=" + sha256, "GITHUB_TOKEN=" + sha1, "secret: " + sha1.toUpperCase(), "password = " + sha256]) {
    assert.deepEqual(scanDiff(diffOf("c.yml", [line])).map(f => f.rule), ["assignment"], line);
  }
  for (const line of ["commit_sha: " + sha1, "checksum=" + sha256, "token_hash: " + sha256, "secret-digest = " + sha1, "tokenHash: " + sha256, "rev_token: " + sha1,
    "passwordDigest: " + sha256, "token_sha256: " + sha256, "secret_commit: " + sha1]) {
    assert.deepEqual(scanDiff(diffOf("c.yml", [line])), [], line);
  }
  // A word that only contains the letters is not a segment of the name.
  assert.deepEqual(scanDiff(diffOf("c.yml", ["token_shade: " + sha1])).map(f => f.rule), ["assignment"]);
});

test("a flag ending in a key word carries a secret; a flag whose name goes on after it does not", () => {
  const value = "S3cr3t" + "Pa55word";
  for (const line of ["mysql --password=" + value, "run --db-password " + value, "run --token " + value, "tool --api_key=" + value, "tool --db-password '" + value + "'"]) {
    assert.deepEqual(scanDiff(diffOf("run.sh", [line])).map(f => f.rule), ["assignment"], line);
  }
  for (const line of ["--password-length=minimum-length", "--password-length 12345678", "--token-file /etc/token/file", "--token-file=" + value, "--secret-dir ./secrets/dir",
    "run --db-password short1", "run --db-password -v", "run --password changeme", "run --password $DB_PASSWORD_VALUE"]) {
    assert.deepEqual(scanDiff(diffOf("run.sh", [line])), [], line);
  }
});

// Direction controls are written as escapes: a literal one in this file would be the risk itself.
const RLO = "\u202E";

test("a direction control in an added line is a hidden-bidi finding with its path and line, never the line", () => {
  const found = scanDiff(diffOf("src/a.ts", ["ok", "const x = \"a" + RLO + "b\";"]));
  assert.deepEqual(found, [{kind: "hidden-bidi", rule: "hidden-bidi", path: "src/a.ts", line: 2}]);
  assert.equal(JSON.stringify(found).includes(RLO), false);
});

test("a removed or context line with a direction control is not a finding", () => {
  const diff = ["diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -1,2 +1,2 @@", " ctx" + RLO, "-old" + RLO, "+new", ""].join("\n");
  assert.deepEqual(scanDiff(diff), []);
});

test("a direction control is found in a line too long to be scanned for secrets, which is still reported as unscanned", () => {
  const found = scanDiff(diffOf("a.ts", ["a".repeat(MAX_SCANNED_LINE + 1) + RLO]));
  assert.deepEqual(found.map(f => f.kind + "/" + f.rule), ["hidden-bidi/hidden-bidi", "unscanned/line-too-long"]);
});

test("hidden-bidi findings are told apart by path and line, and have words for an agent", () => {
  const one: Finding = {kind: "hidden-bidi", rule: "hidden-bidi", path: "a.ts", line: 3};
  const same: Finding = {kind: "hidden-bidi", rule: "hidden-bidi", path: "a.ts", line: 3};
  const other: Finding = {kind: "hidden-bidi", rule: "hidden-bidi", path: "a.ts", line: 4};
  const inPath: Finding = {kind: "hidden-bidi", rule: "hidden-bidi", path: "a.ts"};
  assert.equal(uniqueFindings([one, same, other, inPath]).length, 3);
  assert.deepEqual(checkSummary([one, other]), ["hidden-bidi"]);
  assert.equal(describeFindings([one, inPath]), "hidden-bidi a.ts:3\nhidden-bidi a.ts (in the path)");
});

// Review round: what an agent or a person is shown of a path, and what the hash is made of.
const BIDI = String.fromCharCode(0x202e);

test("a path is shown with its controls as visible code points, without quote marks and line breaks", () => {
  assert.equal(visibleControls("src/ev" + BIDI + "il.ts"), "src/evU+202Eil.ts");
  assert.equal(visibleControls("a\nb\tc\u0000d\u200Be\u2028f"), "aU+000AbU+0009cU+0000dU+200BeU+2028f");
  assert.equal(visibleControls("q\"uo\u201Cte\u201D`x`"), "quotex");
  assert.equal(visibleControls("plain/p\u00e4th \u043f.ts"), "plain/p\u00e4th \u043f.ts");
  assert.equal(visibleControls(String.fromCodePoint(0xe0041)), "U+E0041");
});

test("describeFindings shows a path of any finding without the control, the quote or the break", () => {
  const evil = "src/ev" + BIDI + "il\n\"x.ts";
  const text = describeFindings([
    {kind: "hidden-bidi", rule: "hidden-bidi", path: evil, line: 3}, {kind: "hidden-bidi", rule: "hidden-bidi", path: evil},
    {kind: "secret", rule: "assignment", path: evil, line: 1}, {kind: "large-file", rule: "large-file", path: evil, size: 9}, {kind: "unscanned", rule: "not-utf8", path: evil},
  ]);
  assert.ok(!/[\u202A-\u202E"]/.test(text), text);
  assert.equal(text.split("\n").length, 5, "a line break in a path does not make another line");
  assert.equal(text.split("\n")[0], "hidden-bidi src/evU+202EilU+000Ax.ts:3");
});

test("what an agent reads of a check has visible paths; the findings and the hash of the person are not changed", () => {
  const finding = {kind: "hidden-bidi" as const, rule: "hidden-bidi" as const, path: "a" + BIDI + ".ts", line: 2};
  const check = {findings: [finding, {kind: "protected-branch" as const, rule: "protected-branch" as const, branch: "main"}], hash: "h".repeat(64), omitted: 3};
  const seen = agentCheck(check);
  assert.deepEqual(seen.findings, [{...finding, path: "aU+202E.ts"}, check.findings[1]]);
  assert.equal(seen.hash, check.hash);
  assert.equal(seen.omitted, 3);
  assert.equal(check.findings[0], finding, "the original is not touched");
  assert.equal(finding.path, "a" + BIDI + ".ts");
});

test("the hash input is made of the findings, the tree and the amend flag: dropping a finding changes it", () => {
  const bidi: Finding = {kind: "hidden-bidi", rule: "hidden-bidi", path: "a.ts", line: 1};
  const secret: Finding = {kind: "secret", rule: "env-file", path: ".env"};
  const withBoth = checkHashInput([secret, bidi], "tree", false);
  assert.notEqual(withBoth, checkHashInput([secret], "tree", false));
  assert.notEqual(withBoth, checkHashInput([secret, bidi], "tree", true));
  assert.notEqual(withBoth, checkHashInput([secret, bidi], "other", false));
  assert.equal(withBoth, JSON.stringify([[secret, bidi], "tree", false]));
});

test("a lone surrogate is shown as its code point, a pair is a character", () => {
  assert.equal(visibleControls("a" + String.fromCharCode(0xd800) + "b"), "aU+D800b");
  assert.equal(visibleControls("a" + String.fromCharCode(0xdc00)), "aU+DC00");
  assert.equal(visibleControls("a\u{1F600}b"), "a\u{1F600}b");
});
