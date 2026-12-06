import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gitRunner } from "../src/adapters/bb/git-process.ts";

const keys = ["http.proxy", "core.askPass", "core.sshCommand", "http.extraHeader", "http.cookieFile"];

test("a command that reaches a remote ignores what the copy's own config says about proxy, askpass, ssh command, headers and cookies", async () => {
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

test("the pins never blank a key that git reads as a configured, missing file: an empty http.sslCAInfo or http.sslCert breaks every HTTPS command", () => {
  const source = readFileSync(new URL("../src/adapters/bb/git-process.ts", import.meta.url), "utf8");
  for (const key of ["http.sslCAInfo", "http.sslCert", "http.sslKey", "http.proxyAuthMethod"]) assert.equal(source.includes('"' + key + '="'), false, key);
});
