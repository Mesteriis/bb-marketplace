import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runSetup, setupEnvironment } from "../src/adapters/bb/worktree-setup-git.ts";
import { defaultSetup, setupConfig, type SetupConfig } from "../src/core/worktree-setup/model.ts";

// Fixture "secrets" are assembled from parts so no scanner sees a literal.
const secret = ["sk", "live", "0123456789"].join("-");
const node = dirname(process.execPath);

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "wtsetup-")));
  const source = join(base, "main");
  const target = join(base, "feature");
  const run = (cwd: string, ...args: string[]) => execFileSync("git", args, {cwd, encoding: "utf8"}).trim();
  mkdirSync(source);
  run(source, "init", "-q", "-b", "main");
  run(source, "config", "user.name", "Fixture");
  run(source, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(source, "README.md"), "hello\n");
  mkdirSync(join(source, "scripts"));
  writeFileSync(join(source, "scripts", "setup.sh"), "#!/bin/sh\necho ran\n", {mode: 0o755});
  run(source, "add", ".");
  run(source, "commit", "-qm", "first");
  const make = () => run(source, "worktree", "add", "-q", "-b", "feature", target);
  const setup = (over: Partial<SetupConfig>): SetupConfig => setupConfig.parse({enabled: true, ...over});
  const env = {PATH: node + ":/usr/bin:/bin", HOME: base, TMPDIR: base, GITHUB_TOKEN: "t-" + secret, SSH_AUTH_SOCK: "/tmp/agent.sock", AWS_SECRET_ACCESS_KEY: "k-" + secret,
    MY_API_KEY: secret, BB_THREAD_ID: "thr_x", LANG: "C"};
  return {base, source, target, run, make, setup, env, done: () => rmSync(base, {recursive: true, force: true}),
    go: (config: SetupConfig, extra: Partial<Parameters<typeof runSetup>[0]> = {}) => runSetup({source, target, setup: config, env, ...extra})};
}
const mode = (path: string) => statSync(path).mode & 0o777;

test("a file listed by the owner is copied with its content, mode narrowed to owner bits, and the report carries no content", async () => {
  const f = fixture();
  try {
    f.make();
    writeFileSync(join(f.source, ".env"), "TOKEN_NAME=" + secret + "\n", {mode: 0o664});
    chmodSync(join(f.source, ".env"), 0o664);
    mkdirSync(join(f.source, "cfg", "deep"), {recursive: true});
    writeFileSync(join(f.source, "cfg", "deep", "local.json"), "{}", {mode: 0o600});
    const report = await f.go(f.setup({copy: [".env", "cfg/deep/local.json"]}));
    assert.equal(readFileSync(join(f.target, ".env"), "utf8"), "TOKEN_NAME=" + secret + "\n");
    assert.equal(readFileSync(join(f.target, "cfg/deep/local.json"), "utf8"), "{}");
    assert.equal(mode(join(f.target, ".env")), 0o600);
    assert.deepEqual(report.copy, [{path: ".env", status: "copied", bytes: 12 + secret.length}, {path: "cfg/deep/local.json", status: "copied", bytes: 2}]);
    assert.equal(report.state, "done");
    const text = JSON.stringify(report);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes("TOKEN_NAME"), false);
  } finally { f.done(); }
});

test("a file that already exists in the new worktree is never overwritten", async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.source, ".env"), "NEW\n");
    f.make();
    writeFileSync(join(f.target, ".env"), "OLD\n");
    const report = await f.go(f.setup({copy: [".env"]}));
    assert.equal(readFileSync(join(f.target, ".env"), "utf8"), "OLD\n");
    assert.deepEqual(report.copy, [{path: ".env", status: "exists"}]);
  } finally { f.done(); }
});

test("a file Git tracks is not copied; a missing source is reported missing", async () => {
  const f = fixture();
  try {
    f.make();
    writeFileSync(join(f.source, "README.md"), "changed locally\n");
    const report = await f.go(f.setup({copy: ["README.md", "nope.env"]}));
    assert.equal(readFileSync(join(f.target, "README.md"), "utf8"), "hello\n");
    assert.deepEqual(report.copy, [{path: "README.md", status: "tracked"}, {path: "nope.env", status: "missing"}]);
  } finally { f.done(); }
});

test("a link, a link on a parent, a folder, a file over 1 MiB and a destination link are refused, and nothing is written", async () => {
  const f = fixture();
  try {
    f.make();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "stolen"), secret);
    symlinkSync(join(outside, "stolen"), join(f.source, "link.env"));
    symlinkSync(outside, join(f.source, "linked"));
    mkdirSync(join(f.source, "dir"));
    writeFileSync(join(f.source, "big.env"), Buffer.alloc(2 * 1024 * 1024, 65));
    writeFileSync(join(f.source, "ok.env"), "x");
    symlinkSync(outside, join(f.target, "trap"));
    mkdirSync(join(f.source, "trap"));
    writeFileSync(join(f.source, "trap", "ok2.env"), "y");
    const report = await f.go(f.setup({copy: ["link.env", "linked/stolen", "dir", "big.env", "trap/ok2.env", "ok.env"]}));
    assert.deepEqual(report.copy.map(row => [row.path, row.status, row.code]), [
      ["link.env", "rejected", "NOT_REGULAR"], ["linked/stolen", "rejected", "NOT_REGULAR"], ["dir", "rejected", "NOT_REGULAR"],
      ["big.env", "rejected", "TOO_LARGE"], ["trap/ok2.env", "rejected", "DESTINATION_LINK"], ["ok.env", "copied", undefined]]);
    assert.equal(existsSync(join(outside, "ok2.env")), false);
    assert.equal(existsSync(join(f.target, "link.env")), false);
    assert.equal(existsSync(join(f.target, "big.env")), false);
  } finally { f.done(); }
});

test("a folder swapped for a link out of the worktree after the check: refused, nothing outside is created or written", async () => {
  const f = fixture();
  try {
    f.make();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(join(f.source, "conf"));
    writeFileSync(join(f.source, "conf", "app.env"), secret);
    writeFileSync(join(f.source, "plain.env"), "x");
    const swap = async (destination: string) => {
      if (destination !== join(f.target, "conf")) return;
      rmSync(destination, {recursive: true, force: true});
      symlinkSync(outside, destination);
    };
    const report = await f.go(f.setup({copy: ["conf/app.env", "plain.env"]}), {beforeCreate: swap});
    assert.deepEqual(report.copy.map(row => [row.path, row.status, row.code]), [["conf/app.env", "rejected", "DESTINATION_LINK"], ["plain.env", "copied", undefined]]);
    assert.deepEqual(readdirSync(outside), []);
  } finally { f.done(); }
});

test("a folder swapped out and back around the creation: nothing is written outside and nothing foreign is deleted", async () => {
  const f = fixture();
  try {
    f.make();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(join(f.source, "conf"));
    writeFileSync(join(f.source, "conf", "app.env"), secret);
    const conf = join(f.target, "conf");
    const away = async (destination: string) => { if (destination === conf) { rmSync(conf, {recursive: true, force: true}); symlinkSync(outside, conf); } };
    const back = async (destination: string) => {
      if (destination !== conf) return;
      rmSync(conf, {force: true});
      mkdirSync(conf);
      writeFileSync(join(conf, "app.env"), "decoy");
    };
    const report = await f.go(f.setup({copy: ["conf/app.env"]}), {beforeCreate: away, afterCreate: back});
    assert.deepEqual(report.copy.map(row => [row.path, row.status, row.code]), [["conf/app.env", "rejected", "DESTINATION_LINK"]]);
    const leaked = join(outside, "app.env");
    assert.equal(existsSync(leaked) ? readFileSync(leaked, "utf8") : "", "");
    assert.equal(readFileSync(join(conf, "app.env"), "utf8"), "decoy");
  } finally { f.done(); }
});

test("a dangling link at the destination is not followed", async () => {
  const f = fixture();
  try {
    f.make();
    writeFileSync(join(f.source, ".env"), "x");
    const outside = join(f.base, "elsewhere");
    symlinkSync(outside, join(f.target, ".env"));
    const report = await f.go(f.setup({copy: [".env"]}));
    assert.equal(existsSync(outside), false);
    assert.equal(report.copy[0]!.status, "exists");
  } finally { f.done(); }
});

test("a path that escapes, points into .git or is a pattern never reaches the disk even if the setup object is forged", async () => {
  const f = fixture();
  try {
    f.make();
    writeFileSync(join(f.base, "x"), secret);
    const forged = {...defaultSetup, enabled: true, copy: ["../x", "/etc/passwd", ".git/config", "*.env"]};
    const report = await f.go(forged);
    assert.deepEqual(report.copy.map(row => [row.status, row.code]), Array(4).fill(["rejected", "INVALID_PATH"]));
    assert.equal(existsSync(join(f.target, "..", "x2")), false);
  } finally { f.done(); }
});

test("a command is run without a shell: shell syntax arrives as plain arguments", async () => {
  const f = fixture();
  try {
    f.make();
    const marker = join(f.base, "injected");
    const argv = ["node", "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "a;touch " + marker, "&&", "$(touch " + marker + ")", "`touch " + marker + "`", "|", ">x"];
    const report = await f.go(f.setup({commands: [{argv}]}));
    assert.equal(report.commands[0]!.status, "ok");
    assert.deepEqual(JSON.parse(report.commands[0]!.tail.trim()), argv.slice(3));
    assert.equal(existsSync(marker), false);
    assert.equal(existsSync(join(f.target, "x")), false);
  } finally { f.done(); }
});

test("a command runs in the new worktree with a clean environment and no tokens", async () => {
  const f = fixture();
  try {
    f.make();
    const report = await f.go(f.setup({commands: [{argv: ["node", "-e", "console.log(JSON.stringify({cwd:process.cwd(),env:process.env}))"]}]}));
    const seen = JSON.parse(report.commands[0]!.tail.trim());
    assert.equal(seen.cwd, f.target);
    const names = Object.keys(seen.env).filter(name => !["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(name)).sort();
    for (const gone of ["GITHUB_TOKEN", "SSH_AUTH_SOCK", "AWS_SECRET_ACCESS_KEY", "MY_API_KEY", "BB_THREAD_ID"]) assert.equal(names.includes(gone), false, gone);
    assert.ok(names.every(name => ["PATH", "HOME", "LANG", "TMPDIR", "LC_ALL", "TZ", "CI", "NO_COLOR"].includes(name)), names.join());
    assert.equal(JSON.stringify(seen.env).includes(secret), false);
  } finally { f.done(); }
});

test("the environment builder keeps only its list and drops a PATH entry that is relative, empty or in the worktree", () => {
  const env = setupEnvironment({PATH: ".:/usr/bin::bin:/work/tree/node_modules/.bin:/bin", HOME: "/h", TMPDIR: "/t", LANG: "C", NPM_TOKEN: "x", GH_TOKEN: "y", FOO_SECRET: "z"}, "/work/tree");
  assert.deepEqual(Object.keys(env).sort(), ["CI", "HOME", "LANG", "NO_COLOR", "PATH", "TMPDIR"]);
  assert.equal(env.PATH, "/usr/bin:/bin");
});

test("a bare name is looked up only in the cleaned PATH: a program planted in the worktree or in '.' is not run", async () => {
  const f = fixture();
  try {
    f.make();
    const marker = join(f.base, "planted-ran");
    writeFileSync(join(f.target, "evil"), "#!/bin/sh\ntouch " + marker + "\n", {mode: 0o755});
    const report = await f.go(f.setup({commands: [{argv: ["evil"]}]}), {env: {...f.env, PATH: ".:" + f.target + ":" + node}});
    assert.equal(report.commands[0]!.status, "rejected");
    assert.equal(existsSync(marker), false);
  } finally { f.done(); }
});

test("a relative program inside the worktree is run; one through '..', an absolute path or a link out is not", async () => {
  const f = fixture();
  try {
    f.make();
    const ok = await f.go(f.setup({commands: [{argv: ["./scripts/setup.sh"]}]}));
    assert.deepEqual([ok.commands[0]!.status, ok.commands[0]!.tail.trim()], ["ok", "ran"]);
    const marker = join(f.base, "out-ran");
    writeFileSync(join(f.base, "outside.sh"), "#!/bin/sh\ntouch " + marker + "\n", {mode: 0o755});
    symlinkSync(join(f.base, "outside.sh"), join(f.target, "scripts", "linked.sh"));
    const forged = {...defaultSetup, enabled: true, commands: [{argv: ["../outside.sh"]}, {argv: [join(f.base, "outside.sh")]}, {argv: ["scripts/linked.sh"]}, {argv: ["scripts/missing.sh"]}]};
    const bad = await f.go({...forged, onFailure: "continue"});
    assert.deepEqual(bad.commands.map(row => row.status), ["rejected", "rejected", "rejected", "rejected"]);
    assert.equal(existsSync(marker), false);
  } finally { f.done(); }
});

test("a failing command stops the next ones by default; the worktree stays; continue runs on", async () => {
  const f = fixture();
  try {
    f.make();
    const failing = {argv: ["node", "-e", "process.exit(3)"]};
    const next = {argv: ["node", "-e", "console.log('second')"]};
    const stopped = await f.go(f.setup({commands: [failing, next]}));
    assert.deepEqual(stopped.commands.map(row => [row.status, row.exitCode]), [["failed", 3], ["skipped", null]]);
    assert.equal(stopped.state, "failed");
    assert.equal(existsSync(join(f.target, ".git")), true);
    const go = await f.go(f.setup({commands: [failing, next], onFailure: "continue"}));
    assert.deepEqual(go.commands.map(row => row.status), ["failed", "ok"]);
    assert.equal(go.state, "failed");
  } finally { f.done(); }
});

test("a hanging command is stopped at its timeout together with its children", async () => {
  const f = fixture();
  try {
    f.make();
    const pidFile = join(f.base, "child.pid");
    const code = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(" + JSON.stringify(pidFile) + ",String(c.pid));setInterval(()=>{},1000)";
    const started = Date.now();
    const report = await f.go(f.setup({commands: [{argv: ["node", "-e", code], timeoutMs: 800}]}));
    assert.equal(report.commands[0]!.status, "timeout");
    assert.ok(Date.now() - started < 8000);
    const pid = Number(readFileSync(pidFile, "utf8"));
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  } finally { f.done(); }
});

test("an abort signal stops a running command", async () => {
  const f = fixture();
  try {
    f.make();
    const abort = new AbortController();
    const started = join(f.base, "started");
    // Abort only once the command is really running, however loaded the machine is.
    const watch = setInterval(() => { if (existsSync(started)) abort.abort(); }, 20);
    const code = "require('fs').writeFileSync(" + JSON.stringify(started) + ",'1');setInterval(()=>{},1000)";
    const report = await f.go(f.setup({commands: [{argv: ["node", "-e", code], timeoutMs: 60_000}]}), {signal: abort.signal}).finally(() => clearInterval(watch));
    assert.equal(report.commands[0]!.status, "cancelled");
  } finally { f.done(); }
});

test("10 MiB of output is cut to the last 256 KiB and marked truncated", async () => {
  const f = fixture();
  try {
    f.make();
    const code = "const b='x'.repeat(1024*1024);for(let i=0;i<10;i++)process.stdout.write(b);process.stdout.write('END')";
    const report = await f.go(f.setup({commands: [{argv: ["node", "-e", code], timeoutMs: 60_000}]}));
    const row = report.commands[0]!;
    assert.equal(row.status, "ok");
    assert.equal(row.truncated, true);
    assert.ok(row.tail.length <= 256 * 1024);
    assert.ok(row.tail.endsWith("END"));
  } finally { f.done(); }
});

test("the total ceiling shortens a command to what is left of it", async () => {
  const f = fixture();
  try {
    f.make();
    const report = await f.go(f.setup({commands: [{argv: ["node", "-e", "setInterval(()=>{},1000)"], timeoutMs: 60_000}]}), {totalMs: 700});
    assert.equal(report.commands[0]!.status, "timeout");
  } finally { f.done(); }
});

test("a disabled setup does nothing: no copy, no command", async () => {
  const f = fixture();
  try {
    f.make();
    writeFileSync(join(f.source, ".env"), "x");
    const report = await f.go({...f.setup({copy: [".env"], commands: [{argv: ["node", "-e", "require('fs').writeFileSync('ran','1')"]}]}), enabled: false});
    assert.deepEqual(report, {state: "done", copy: [], commands: []});
    assert.equal(existsSync(join(f.target, ".env")), false);
    assert.equal(existsSync(join(f.target, "ran")), false);
  } finally { f.done(); }
});

test("the target must be a linked worktree of the source, never the source itself", async () => {
  const f = fixture();
  try {
    await assert.rejects(runSetup({source: f.source, target: f.source, setup: f.setup({commands: [{argv: ["node", "-e", "1"]}]}), env: f.env}), /INVALID_WORKTREE/);
    const stranger = join(f.base, "stranger");
    mkdirSync(stranger);
    f.run(stranger, "init", "-q");
    await assert.rejects(runSetup({source: f.source, target: stranger, setup: f.setup({commands: [{argv: ["node", "-e", "1"]}]}), env: f.env}), /INVALID_WORKTREE/);
  } finally { f.done(); }
});

test("a bare name that a PATH folder outside the worktree links into the worktree is not run", async () => {
  const f = fixture();
  try {
    f.make();
    const marker = join(f.base, "linked-ran");
    const bin = join(f.base, "bin");
    mkdirSync(bin);
    writeFileSync(join(f.target, "evil"), "#!/bin/sh\ntouch " + marker + "\n", {mode: 0o755});
    symlinkSync(join(f.target, "evil"), join(bin, "evil"));
    const report = await f.go(f.setup({commands: [{argv: ["evil"]}]}), {env: {...f.env, PATH: bin + ":" + node}});
    assert.equal(report.commands[0]!.status, "rejected");
    assert.equal(existsSync(marker), false);
  } finally { f.done(); }
});
