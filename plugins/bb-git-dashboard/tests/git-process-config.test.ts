import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gitRunner } from "../src/adapters/bb/git-process.ts";

const keys = ["http.proxy", "http.sslCAInfo", "core.askPass", "core.sshCommand", "http.extraHeader", "http.cookieFile", "http.sslCert", "http.sslKey"];

test("a command that reaches a remote ignores what the copy's own config says about proxy, CA file, askpass, ssh command and headers", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "git-process-config-")));
  try {
    execFileSync("git", ["init", "-q", root]);
    for (const key of keys) execFileSync("git", ["config", "--local", key, "planted-value"], {cwd: root});
    const value = async (transport: Parameters<typeof gitRunner>[2], key: string) => (await gitRunner(root, undefined, transport)(["config", "--get", key], {codes: [0, 1]})).text;
    for (const key of keys) {
      assert.equal(await value(undefined, key), "planted-value\n", "a local-only command still reads the config: " + key);
      assert.equal(await value({ssh: true}, key), "\n", "ssh: " + key);
      assert.equal(await value({username: "u", helper: "osxkeychain"}, key), "\n", "https: " + key);
    }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
