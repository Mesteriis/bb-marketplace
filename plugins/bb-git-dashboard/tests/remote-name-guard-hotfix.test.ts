import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { catalogGit } from "../src/adapters/bb/catalog-host.ts";
import { exchangeHttps, localGit } from "../src/adapters/bb/local-git.ts";

// A remote whose NAME is a URL (a `/` and a `:` in the name) is picked up by a command that gives that URL, with its own `url` key:
// the network call then goes to another address. The copy's safe config refuses such a name before any command runs.

let base: string;
let root: string;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root, encoding: "utf8"}).trim();
const servers: Server[] = [];

/** A local listener that counts connections and drops them: the address an attacker would like the call to reach. */
async function listener() {
  let connections = 0;
  const server = createServer(socket => { connections += 1; socket.destroy(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return {port: (server.address() as {port: number}).port, count: () => connections};
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "remote-name-guard-")));
  root = join(base, "copy");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "-q", "--allow-empty", "-m", "Initial");
});
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  rmSync(base, {recursive: true, force: true});
});

test("a remote named like the address that a command gives never redirects the call: refused before any network, nothing reaches the other address", async () => {
  const wanted = await listener();
  const evil = await listener();
  const url = `https://127.0.0.1:${wanted.port}/o/r.git`;
  git("remote", "add", "origin", url);
  git("config", `remote.${url}.url`, `https://127.0.0.1:${evil.port}/x.git`);
  const calls: [string, () => Promise<unknown>][] = [
    ["status", () => localGit(root, {kind: "status"})],
    ["fetch by url", () => exchangeHttps(root, url, {username: "u", host: "127.0.0.1:" + wanted.port}, {kind: "fetch"})],
    ["push by url", () => exchangeHttps(root, url, {username: "u", host: "127.0.0.1:" + wanted.port}, {kind: "push", expected: git("rev-parse", "HEAD"), branch: "main"})],
    ["push tag (ls-remote and push by url)", () => exchangeHttps(root, url, {username: "u", host: "127.0.0.1:" + wanted.port}, {kind: "pushTag", name: "v1", expected: git("rev-parse", "HEAD")})],
    ["catalog fetch", () => catalogGit(base, root, "fetch", {username: "u", host: "127.0.0.1:" + wanted.port})],
    ["catalog pull", () => catalogGit(base, root, "pull", {username: "u", host: "127.0.0.1:" + wanted.port})],
  ];
  for (const [name, call] of calls) {
    await assert.rejects(call(), /UNSUPPORTED_REPOSITORY_CONFIG/, name);
  }
  assert.equal(evil.count(), 0, "nothing reached the address the planted remote named");
  assert.equal(wanted.count(), 0, "nothing was sent before the refusal");
});

test("a remote name with a slash or a colon is refused, in the fetch key and the metadata key alike", async () => {
  for (const key of ["remote.a/b.url", "remote.a:b.fetch", "remote.https://h/x.fetch"]) {
    git("config", key, "value");
    await assert.rejects(localGit(root, {kind: "status"}), /UNSUPPORTED_REPOSITORY_CONFIG/, key);
    git("config", "--unset", key);
  }
  git("config", "remote.a/b.gh-resolved", "base");
  await assert.rejects(catalogGit(base, root, "status", null), /UNSUPPORTED_REPOSITORY_CONFIG/);
});

test("ordinary remote names still work: origin, upstream, my-fork, fork.2, with their url and fetch keys", async () => {
  for (const name of ["origin", "upstream", "my-fork", "fork.2", "Fork_3"]) {
    git("remote", "add", name, `https://example.invalid/o/${name}.git`);
    git("config", `remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${name}/*`);
  }
  const state = await localGit(root, {kind: "status"});
  assert.equal(state.branch, "main");
});
