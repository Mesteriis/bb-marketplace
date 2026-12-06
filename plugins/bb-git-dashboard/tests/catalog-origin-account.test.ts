import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { accountHostOf, addressOnHost, pickAccount } from "../src/core/catalog/account-host.ts";
import { parseConfigRemotes } from "../src/core/catalog/catalog.ts";
import { catalogHandlers } from "../src/adapters/bb/catalog-rpc.ts";
import { catalogGit, catalogLocal, catalogOrigin } from "../src/adapters/bb/catalog-host.ts";
import { assertAccountHost } from "../src/adapters/bb/account-host.ts";
import { cloneHttps, exchangeHttps } from "../src/adapters/bb/local-git.ts";
import { publishFirst, saveCredential } from "../src/adapters/bb/scaffold-host.ts";

test("an account's host is its origin's host and non-default port; only api.github.com is the web host github.com", () => {
  assert.equal(accountHostOf("https://API.GitHub.com/"), "github.com");
  assert.equal(accountHostOf("https://api.github.com:8443/"), "github.com");
  assert.equal(accountHostOf("https://api.gitea.example/"), "api.gitea.example");
  assert.equal(accountHostOf("https://git.example.org:8443/x"), "git.example.org:8443");
  assert.equal(accountHostOf("https://git.example.org:443/x"), "git.example.org");
  assert.equal(accountHostOf("nonsense"), null);
});

test("an address is on a host in https, ssh and scp form; github.com.evil.example and gist.github.com are not github.com", () => {
  assert.equal(addressOnHost("https://git.example.org/o/r.git", "git.example.org"), true);
  assert.equal(addressOnHost("ssh://git@git.example.org:2222/o/r", "git.example.org"), true);
  assert.equal(addressOnHost("git@git.example.org:o/r.git", "git.example.org"), true);
  assert.equal(addressOnHost("git@other.example.org:o/r.git", "git.example.org"), false);
  assert.equal(addressOnHost("/local/path", "git.example.org"), false);
  for (const host of ["github.com.evil.example", "gist.github.com", "api.github.com"]) assert.equal(addressOnHost("https://" + host + "/o/r", "github.com"), false, host);
  assert.equal(addressOnHost("https://api.gitea.example/o/r", "api.gitea.example"), true);
  assert.equal(addressOnHost("https://gitea.example/o/r", "api.gitea.example"), false);
});

test("an https address matches the account's port: the default is 443, a non-default port of the account must be the address's; ssh ports are not compared", () => {
  assert.equal(addressOnHost("https://github.com/o/r", "github.com"), true);
  assert.equal(addressOnHost("https://github.com:443/o/r", "github.com"), true);
  assert.equal(addressOnHost("https://github.com:8443/o/r", "github.com"), false);
  assert.equal(addressOnHost("https://ghe.example.org:8443/o/r", "ghe.example.org:8443"), true);
  assert.equal(addressOnHost("https://ghe.example.org:9443/o/r", "ghe.example.org:8443"), false);
  assert.equal(addressOnHost("https://ghe.example.org/o/r", "ghe.example.org:8443"), false);
  assert.equal(addressOnHost("ssh://git@github.com:2222/o/r", "github.com"), true);
  assert.equal(addressOnHost("git@ghe.example.org:o/r", "ghe.example.org:8443"), true);
});

test("an account is picked by the origin's host: one that lists the repository first, none for ssh", () => {
  const accounts = [{id: "a", origin: "https://one.example.org"}, {id: "b", origin: "https://two.example.org"}, {id: "c", origin: "https://two.example.org"}];
  assert.equal(pickAccount("https://two.example.org/o/r", accounts, [])?.id, "b");
  assert.equal(pickAccount("https://two.example.org/o/r", accounts, ["c"])?.id, "c");
  assert.equal(pickAccount("https://three.example.org/o/r", accounts, []), undefined);
  assert.equal(pickAccount("git@two.example.org:o/r", accounts, ["b"]), undefined);
});

test("config remotes are read as Git reads them: old header, url on the header line, trailing comments", () => {
  assert.deepEqual(parseConfigRemotes('[remote "upstream"]\n\turl = https://a.example.org/u/r\n[remote.origin]\n\turl = https://b.example.org/o/r\n'),
    ["https://b.example.org/o/r", "https://a.example.org/u/r"]);
  assert.deepEqual(parseConfigRemotes('[remote "origin"] url = https://b.example.org/o/r\n'), ["https://b.example.org/o/r"]);
  assert.deepEqual(parseConfigRemotes('[remote "origin"]\n\turl = https://b.example.org/o/r # c\n\tURL = https://c.example.org/o/r ; d\n'),
    ["https://b.example.org/o/r", "https://c.example.org/o/r"]);
  assert.deepEqual(parseConfigRemotes('[Remote "origin"]\n\turl = "https://b.example.org/o/r"\n[branch "x"]\n\turl = nope\n'), ["https://b.example.org/o/r"]);
});

test("an address is checked against the account's host; an ssh alias is written with its host first", async () => {
  await assertAccountHost("https://git.example.org/o/r", "git.example.org");
  await assertAccountHost("git@git.example.org:o/r", "git.example.org");
  await assert.rejects(assertAccountHost("https://github.com:8443/o/r", "github.com"), {message: "ACCOUNT_HOST_MISMATCH"});
  await assertAccountHost("work-gitlab:team/svc", "gitlab.example.org", async alias => alias === "work-gitlab" ? "gitlab.example.org" : "x");
  for (const [address, resolve] of [["https://evil.example.org/o/r", undefined], ["git@evil.example.org:o/r", undefined],
    ["work-gitlab:team/svc", async () => "evil.example.org"], ["work-gitlab:team/svc", async () => { throw new Error("x"); }], ["not an address", undefined]] as const) {
    await assert.rejects(assertAccountHost(address, "gitlab.example.org", resolve), {message: "ACCOUNT_HOST_MISMATCH"}, address);
  }
});

let base: string, listeners: {server: Server; hits: number; port: number}[];
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], {cwd, encoding: "utf8", env: {...process.env, GIT_CONFIG_GLOBAL: "/dev/null"}});
const listen = async () => {
  const entry = {hits: 0, port: 0, server: createServer(socket => { entry.hits++; socket.destroy(); })};
  await new Promise<void>(resolve => entry.server.listen(0, "127.0.0.1", resolve));
  entry.port = (entry.server.address() as {port: number}).port;
  listeners.push(entry);
  return entry;
};
const settle = () => new Promise(resolve => setTimeout(resolve, 200));
const projects = () => join(base, "projects");
const copy = (name: string) => join(projects(), name);
beforeEach(() => { base = realpathSync(mkdtempSync(join(tmpdir(), "catalog-origin-"))); mkdirSync(projects()); listeners = []; });
afterEach(async () => { for (const {server} of listeners) await new Promise(resolve => server.close(resolve)); rmSync(base, {recursive: true, force: true}); });
const makeCopy = (name: string) => {
  git(base, "init", "-q", "-b", "main", copy(name));
  writeFileSync(join(copy(name), "a"), "a\n"); git(copy(name), "add", "."); git(copy(name), "commit", "-qm", "first");
};
// Host "localhost" is account A's server and "127.0.0.1" account B's: two names for the one machine, so the listeners tell them apart.
const accountA = (port: number) => ({id: "a", kind: "gitea" as const, label: "A", origin: "https://localhost:" + port, organization: "", username: "user-a"});
const accountB = (port: number) => ({id: "b", kind: "gitea" as const, label: "B", origin: "https://127.0.0.1:" + port, organization: "", username: "user-b"});

function handlers(accounts: ReturnType<typeof accountA>[]) {
  const calls: {name: string; input: any}[] = [];
  const realHost: Record<string, (input: any) => Promise<unknown>> = {
    catalogLocal: async ({root, exclude}) => ({ok: true, ...await catalogLocal(root, exclude)}),
    catalogOrigin: async ({projectsRoot, root}) => ({ok: true, url: await catalogOrigin(projectsRoot, root)}),
    catalogGit: async ({projectsRoot, root, action, https}) => {
      try { return {ok: true, value: await catalogGit(projectsRoot, root, action, https)}; }
      catch (error) { return {ok: false, code: (error as Error).message, next: ""}; }
    },
  };
  const bb: any = {
    hosts: {experimental_client: () => ({call: async (name: string, input: any) => { calls.push({name, input}); return realHost[name]!(input); }})},
    storage: {kv: {get: async () => undefined, set: async () => undefined}}, realtime: {publish: () => undefined}, log: {warn: () => undefined},
  };
  const rpc = catalogHandlers(bb, {rules: async () => ({root: projects(), exclude: []}), accounts: async () => accounts,
    repositories: async () => ({ok: true, value: {items: [], more: false}}) as never, pulls: async () => ({ok: true, items: [], more: false})});
  return {rpc, calls, bulk: (action: "fetch" | "pull" | "status", roots: string[]) => (rpc.catalogBulk as any)({hostId: "h", roots, action}, {experimental_caller: {kind: "client"}}) as Promise<any>};
}
// A copy with the other server as `upstream` (listed first in the file, so a first-remote choice would take it).
async function twoServers(config: (a: number, b: number) => string) {
  const [a, b] = [await listen(), await listen()];
  makeCopy("app");
  const file = join(copy("app"), ".git", "config");
  writeFileSync(file, "[core]\n\trepositoryformatversion = 0\n\tbare = false\n" + config(a.port, b.port));
  return {a, b, rpc: handlers([accountA(a.port), accountB(b.port)])};
}
const forms: [string, (a: number, b: number) => string][] = [
  ["quoted header", (a, b) => `[remote "upstream"]\n\turl = https://localhost:${a}/u/r\n[remote "origin"]\n\turl = https://127.0.0.1:${b}/o/r\n`],
  ["old header", (a, b) => `[remote "upstream"]\n\turl = https://localhost:${a}/u/r\n[remote.origin]\n\turl = https://127.0.0.1:${b}/o/r\n`],
  ["url on the header line", (a, b) => `[remote "upstream"]\n\turl = https://localhost:${a}/u/r\n[remote "origin"] url = https://127.0.0.1:${b}/o/r\n`],
  ["trailing comment", (a, b) => `[remote "upstream"]\n\turl = https://localhost:${a}/u/r\n[remote "origin"]\n\turl = https://127.0.0.1:${b}/o/r # c\n`],
];
for (const [name, config] of forms) {
  test(`catalog fetch uses the account of the real origin, not the other remote (${name}); the other server gets no connection`, async () => {
    const {a, b, rpc} = await twoServers(config);
    assert.equal(git(copy("app"), "remote", "get-url", "origin").trim(), `https://127.0.0.1:${b.port}/o/r`);
    await rpc.bulk("fetch", [copy("app")]);
    await settle();
    const fetched = rpc.calls.find(call => call.name === "catalogGit")!;
    assert.deepEqual(fetched.input.https, {username: "user-b", host: "127.0.0.1:" + b.port});
    assert.equal(a.hits, 0);
    assert.ok(b.hits >= 1);
  });
}

test("a host that does not match the account is refused before any command runs: every path, no connection", async () => {
  const b = await listen();
  makeCopy("app");
  git(copy("app"), "remote", "add", "origin", `https://127.0.0.1:${b.port}/o/r`);
  const head = git(copy("app"), "rev-parse", "HEAD").trim();
  const wrong = {username: "u", host: "localhost"};
  const code = async (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
  assert.equal(await code(catalogGit(projects(), copy("app"), "fetch", wrong)), "ACCOUNT_HOST_MISMATCH");
  assert.equal(await code(catalogGit(projects(), copy("app"), "pull", wrong)), "ACCOUNT_HOST_MISMATCH");
  const url = `https://127.0.0.1:${b.port}/o/r`;
  assert.equal(await code(cloneHttps(url, wrong, join(projects(), "cloned"))), "ACCOUNT_HOST_MISMATCH");
  for (const action of [{kind: "fetch"}, {kind: "push", expected: head, branch: "main"}, {kind: "pushTag", name: "v1", expected: head}] as const) {
    assert.equal(await code(exchangeHttps(copy("app"), url, wrong, action)), "ACCOUNT_HOST_MISMATCH", action.kind);
  }
  assert.equal(await code(publishFirst(copy("app"), "0".repeat(64), url, wrong)), "ACCOUNT_HOST_MISMATCH");
  assert.equal(await code(saveCredential(copy("app"), "0".repeat(64), url, wrong, "secret")), "ACCOUNT_HOST_MISMATCH");
  await settle();
  assert.equal(b.hits, 0);
});

test("the same calls with the matching host reach the server", async () => {
  const b = await listen();
  makeCopy("app");
  const url = `https://127.0.0.1:${b.port}/o/r`;
  git(copy("app"), "remote", "add", "origin", url);
  const right = {username: "u", host: "127.0.0.1:" + b.port};
  await assert.rejects(catalogGit(projects(), copy("app"), "fetch", right));
  await settle();
  assert.ok(b.hits >= 1);
  const before = b.hits;
  await assert.rejects(cloneHttps(url, right, join(projects(), "cloned")));
  await settle();
  assert.ok(b.hits > before);
});
