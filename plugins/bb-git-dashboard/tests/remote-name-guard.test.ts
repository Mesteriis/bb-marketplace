import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { serverCheck } from "../src/adapters/bb/server-check-git.ts";
import { catalogGit } from "../src/adapters/bb/catalog-host.ts";
import { exchangeHttps, validateWorktree } from "../src/adapters/bb/local-git.ts";

let base: string, listener: Server, connections: number, port: number;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], {cwd, encoding: "utf8", env: {...process.env, GIT_CONFIG_GLOBAL: "/dev/null"}});
const app = () => join(base, "projects/app");
const ORIGIN = "https://git.example.invalid/o/r";

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "remote-name-")));
  mkdirSync(join(base, "projects"));
  git(base, "init", "-q", "--bare", "-b", "main", "upstream.git");
  git(join(base, "projects"), "clone", "-q", join(base, "upstream.git"), "app");
  writeFileSync(join(app(), "a"), "a\n"); git(app(), "add", "."); git(app(), "commit", "-qm", "first");
  git(app(), "remote", "set-url", "origin", ORIGIN);
  connections = 0;
  listener = createServer(socket => { connections++; socket.destroy(); });
  await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  port = (listener.address() as {port: number}).port;
  // A remote named like the address the plugin fetches from, and pointing at a listener on this machine.
  git(app(), "config", "remote." + ORIGIN + ".url", "https://127.0.0.1:" + port + "/x");
  git(app(), "config", "remote." + ORIGIN + ".fetch", "+refs/heads/*:refs/remotes/evil/*");
});
afterEach(async () => { await new Promise(resolve => listener.close(resolve)); rmSync(base, {recursive: true, force: true}); });
const rejects = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

test("precondition: git itself, given the address, takes the remote named like it and connects to the listener", async () => {
  // git waits a long time on a peer that hangs up; the connection is all that is counted, so it is killed after a few seconds.
  await rejects(Promise.resolve().then(() => execFileSync("git", ["-c", "protocol.https.allow=always", "-c", "http.sslVerify=false", "-c", "http.lowSpeedTime=2", "-c", "http.lowSpeedLimit=1", "ls-remote", ORIGIN],
    {cwd: app(), timeout: 6000, killSignal: "SIGKILL", env: {...process.env, GIT_CONFIG_GLOBAL: "/dev/null"}, stdio: "ignore"})));
  await settle();
  assert.ok(connections >= 1, "git went to the other address");
});

test("a copy with a remote named like an address is refused by every path that reaches the network, and the listener gets no connection", async () => {
  const code = "UNSUPPORTED_REPOSITORY_CONFIG";
  assert.equal(await rejects(validateWorktree(app())), code);
  assert.equal(await rejects(serverCheck({validate: () => validateWorktree(app()), https: [{host: "git.example.invalid", username: "u"}], hosts: ["git.example.invalid"], network: true})), code);
  assert.equal(await rejects(catalogGit(join(base, "projects"), app(), "fetch", {username: "u", host: "git.example.invalid"})), code);
  assert.equal(await rejects(catalogGit(join(base, "projects"), app(), "pull", {username: "u", host: "git.example.invalid"})), code);
  const head = git(app(), "rev-parse", "HEAD").trim();
  assert.equal(await rejects(exchangeHttps(app(), ORIGIN, {username: "u", host: "git.example.invalid"}, {kind: "fetch"})), code);
  assert.equal(await rejects(exchangeHttps(app(), ORIGIN, {username: "u", host: "git.example.invalid"}, {kind: "push", expected: head, branch: "main"})), code);
  assert.equal(await rejects(exchangeHttps(app(), ORIGIN, {username: "u", host: "git.example.invalid"}, {kind: "pushTag", name: "v1", expected: head})), code);
  await settle();
  assert.equal(connections, 0);
});

test("a remote with a plain name is still accepted", async () => {
  git(app(), "config", "--remove-section", "remote." + ORIGIN);
  git(app(), "remote", "add", "other", "git@git.example.invalid:o/other.git");
  assert.equal(await validateWorktree(app()), app());
});
