import { test } from "node:test";
import assert from "node:assert/strict";
import { LARGE_FILE_BYTES, checkSummary, protectedBranchFinding, scanDiff, secretFileRule } from "../src/core/commit-check.ts";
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
    "token = \"process.env.TOKEN_VALUE\"", "api_key = \"example-api-key-0\"", "password = \"short\"", "password = \"\"", "password = process.env.PASSWORD"];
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
