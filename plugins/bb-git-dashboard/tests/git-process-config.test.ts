import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

test("the protocols that start a program or read a file are never allowed on a remote command, whatever the copy's config says", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "git-process-proto-")));
  try {
    execFileSync("git", ["init", "-q", root]);
    const marker = join(root, "ran-marker");
    writeFileSync(join(root, "payload.sh"), "#!/bin/sh\ntouch " + marker + "\n", {mode: 0o755});
    for (const protocol of ["ext", "fd", "file", "git", "http"]) execFileSync("git", ["config", "--local", "protocol." + protocol + ".allow", "always"], {cwd: root});
    for (const transport of [{ssh: true}, {username: "u", helper: "osxkeychain"}] as const) {
      await assert.rejects(gitRunner(root, undefined, transport)(["ls-remote", "ext::" + join(root, "payload.sh")]));
      await assert.rejects(gitRunner(root, undefined, transport)(["ls-remote", "fd::3"]));
      await assert.rejects(gitRunner(root, undefined, transport)(["ls-remote", root]));
      assert.equal(existsSync(marker), false);
    }
    // a local-only runner never allows ext:: or fd:: either
    await assert.rejects(gitRunner(root)(["ls-remote", "ext::" + join(root, "payload.sh")]));
    assert.equal(existsSync(marker), false);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
