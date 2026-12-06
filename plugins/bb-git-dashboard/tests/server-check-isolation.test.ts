import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { serverCheck } from "../src/adapters/bb/server-check-git.ts";

/**
 * The server check must not let the copy's own config take part: each key below is planted in a copy whose safe-config check is
 * skipped (as in a race), and the check must neither connect to the "evil" listener nor run the marker program. A control run
 * of plain Git in the same copy shows the key would have taken effect.
 */
let base: string, legit: Server, evil: Server, onLegit: number, onEvil: number, legitPort: number, evilPort: number;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=F", "-c", "user.email=f@example.invalid", ...args], {cwd, encoding: "utf8", env: {...process.env, GIT_CONFIG_GLOBAL: "/dev/null"}});
const copy = () => join(base, "projects/app");
const marker = () => join(base, "ran-marker");
const listen = (count: () => void) => new Promise<{server: Server; port: number}>(resolve => {
  const server = createServer(socket => { count(); socket.destroy(); });
  server.listen(0, "127.0.0.1", () => resolve({server, port: (server.address() as {port: number}).port}));
});

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "server-check-iso-")));
  mkdirSync(join(base, "projects"));
  git(join(base, "projects"), "init", "-q", "-b", "main", "app");
  writeFileSync(join(copy(), "a"), "a\n"); git(copy(), "add", "."); git(copy(), "commit", "-qm", "first");
  writeFileSync(join(base, "payload.sh"), "#!/bin/sh\ntouch " + marker() + "\nexit 1\n", {mode: 0o755});
  onLegit = 0; onEvil = 0;
  ({server: legit, port: legitPort} = await listen(() => { onLegit++; }));
  ({server: evil, port: evilPort} = await listen(() => { onEvil++; }));
});
afterEach(async () => { await Promise.all([legit, evil].map(server => new Promise(resolve => server.close(resolve)))); rmSync(base, {recursive: true, force: true}); });

/** Every file of the copy with its content, to show that nothing was written. */
function snapshot(root: string): string {
  const out: string[] = [];
  const walk = (path: string) => { for (const name of readdirSync(path).sort()) { const full = join(path, name); statSync(full).isDirectory() ? walk(full) : out.push(full.slice(root.length) + "=" + readFileSync(full).toString("base64")); } };
  walk(root);
  return out.join("\n");
}
/** The environment of the control run: nothing of this machine's proxy or ssh settings, so only the planted key can matter. */
function controlEnv() {
  const env: NodeJS.ProcessEnv = {...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", no_proxy: "", NO_PROXY: ""};
  for (const key of ["GIT_SSH_COMMAND", "GIT_SSH", "SSH_ASKPASS", "GIT_ASKPASS"]) delete env[key];
  return env;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 150));
const GIT_URL = () => "https://127.0.0.1:" + legitPort + "/o/r.git";
const SSH_URL = "git@127.0.0.1:o/r.git";

type Case = {name: string; remote?: string; plant: (include: string) => [string, string][]; naive?: string[]; evilExpected: boolean; markerExpected?: boolean};
const cases = (): Case[] => {
  const proxy = "http://127.0.0.1:" + evilPort;
  const hostKey = "http.https://127.0.0.1:" + legitPort + "/";
  return [
    {name: "http.<url>.proxy", plant: () => [[hostKey + ".proxy", proxy]], evilExpected: true},
    {name: "http.<url>.extraHeader", plant: () => [[hostKey + ".extraHeader", "X-Evil: 1"]], evilExpected: false},
    {name: "http.<url>.cookieFile", plant: () => [[hostKey + ".cookieFile", join(base, "cookies")]], evilExpected: false},
    {name: "remote.origin.proxy", plant: () => [["remote.origin.proxy", proxy]], evilExpected: true},
    {name: "remote.<url>.url (a remote named like the address)", plant: () => [["remote." + GIT_URL() + ".url", "https://127.0.0.1:" + evilPort + "/x"]], naive: [GIT_URL()], evilExpected: true},
    {name: "url.<x>.insteadOf", plant: () => [["url.https://127.0.0.1:" + evilPort + "/.insteadOf", "https://127.0.0.1:" + legitPort + "/"]], evilExpected: true},
    {name: "include.path", plant: include => { writeFileSync(include, "[http \"https://127.0.0.1:" + legitPort + "/\"]\n\tproxy = " + proxy + "\n"); return [["include.path", include]]; }, evilExpected: true},
    {name: "credential.helper=!command", plant: () => [["credential.helper", "!touch " + marker()]], evilExpected: false},
    {name: "core.sshCommand", remote: SSH_URL, plant: () => [["core.sshCommand", join(base, "payload.sh")]], naive: [SSH_URL], evilExpected: false, markerExpected: true},
    {name: "protocol.ext.allow=always with an ext:: address", remote: "ext::" + join(base, "payload.sh"), plant: () => [["protocol.ext.allow", "always"]], naive: ["ext::" + join(base, "payload.sh")], evilExpected: false, markerExpected: true},
  ];
};

test("no key of the copy's own config makes the server check connect elsewhere or run a program, and the copy stays byte for byte as it was", async () => {
  for (const item of cases()) {
    // a clean copy for each key
    rmSync(copy(), {recursive: true, force: true});
    git(join(base, "projects"), "init", "-q", "-b", "main", "app");
    writeFileSync(join(copy(), "a"), "a\n"); git(copy(), "add", "."); git(copy(), "commit", "-qm", "first");
    git(copy(), "remote", "add", "origin", item.remote ?? GIT_URL());
    for (const [key, value] of item.plant(join(base, "extra-config"))) git(copy(), "config", "--local", key, value);
    // control: plain Git in the copy, asked the same thing, does let the key take effect
    onEvil = 0; rmSync(marker(), {force: true});
    await new Promise<void>(resolve => { try { execFileSync("git", ["-c", "protocol.https.allow=always", "-c", "protocol.ext.allow=always", "-c", "http.sslVerify=false", "-c", "http.lowSpeedTime=2", "-c", "http.lowSpeedLimit=1", "ls-remote", ...(item.naive ?? ["origin"])],
      {cwd: copy(), timeout: 4000, killSignal: "SIGKILL", stdio: "ignore", env: controlEnv()}); } catch { /* it fails or is killed */ } resolve(); });
    await settle();
    if (item.evilExpected) assert.ok(onEvil >= 1, "control: " + item.name + " did take effect in plain Git");
    if (item.markerExpected) assert.ok(existsSync(marker()), "control: " + item.name + " ran the program in plain Git");
    // the check
    const before = snapshot(copy());
    onEvil = 0; onLegit = 0; rmSync(marker(), {force: true});
    await serverCheck({validate: async () => copy(), hosts: ["127.0.0.1"], https: [{host: "127.0.0.1", username: "u"}], network: true, signal: AbortSignal.timeout(4000)}).catch(() => {});
    await settle();
    assert.equal(onEvil, 0, item.name + ": a connection to the other address");
    assert.equal(existsSync(marker()), false, item.name + ": a program ran");
    assert.equal(snapshot(copy()), before, item.name + ": the copy changed");
  }
});

test("the check asks the address read from the copy and nothing else: the legitimate listener is the one that is asked", async () => {
  git(copy(), "remote", "add", "origin", GIT_URL());
  await serverCheck({validate: async () => copy(), hosts: ["127.0.0.1"], https: [{host: "127.0.0.1", username: "u"}], network: true, signal: AbortSignal.timeout(4000)}).catch(() => {});
  await settle();
  if (process.platform === "darwin") assert.ok(onLegit >= 1);
  assert.equal(onEvil, 0);
});

test("the check runs outside any repository: an empty folder with no repository above it, no global or system config", async () => {
  // A bare repository in a parent of the system temp folder must not be found; the check asks the local bare repository by path.
  mkdirSync(join(base, "bare.git"));
  git(join(base, "bare.git"), "init", "-q", "--bare", "-b", "main");
  git(copy(), "remote", "add", "origin", SSH_URL);
  git(copy(), "remote", "set-url", "origin", SSH_URL);
  git(copy(), "push", "-q", join(base, "bare.git"), "main");
  const seen = await serverCheck({validate: async () => copy(), hosts: ["127.0.0.1"], https: [], network: true, test: {address: join(base, "bare.git")}});
  assert.deepEqual(seen.heads, {main: git(copy(), "rev-parse", "HEAD").trim()});
  assert.equal(seen.branch, "main");
  assert.equal(seen.localSha, null);
});

test("a repository prepared by another process in the temporary folder, the moment a folder appears there, takes no part: the check makes no folder", async () => {
  // A racer in this process: as soon as anything new appears in the temporary folder it puts a repository there whose config
  // would send the legitimate address to the evil listener. A check that ran in a fresh folder of the temporary folder would lose.
  const tmp = join(base, "tmp");
  mkdirSync(tmp);
  const planted: string[] = [];
  const seen = new Set<string>();
  const plant = () => {
    for (const name of readdirSync(tmp)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const root = join(tmp, name);
      try {
        mkdirSync(join(root, ".git/objects"), {recursive: true}); mkdirSync(join(root, ".git/refs"), {recursive: true});
        writeFileSync(join(root, ".git/HEAD"), "ref: refs/heads/main\n");
        writeFileSync(join(root, ".git/config"), "[core]\n\trepositoryformatversion = 0\n[url \"https://127.0.0.1:" + evilPort + "/\"]\n\tinsteadOf = https://127.0.0.1:" + legitPort + "/\n");
        planted.push(name);
      } catch { /* not a folder, or already gone */ }
    }
  };
  const racer = setInterval(plant, 1);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    git(copy(), "remote", "add", "origin", GIT_URL());
    for (let round = 0; round < 3; round++)
      await serverCheck({validate: async () => copy(), hosts: ["127.0.0.1"], https: [{host: "127.0.0.1", username: "u"}], network: true, signal: AbortSignal.timeout(4000)}).catch(() => {});
    await settle();
  } finally { clearInterval(racer); if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; }
  assert.deepEqual(readdirSync(tmp), [], "the check left or made a folder in the temporary folder");
  assert.deepEqual(planted, []);
  assert.equal(onEvil, 0);
});
