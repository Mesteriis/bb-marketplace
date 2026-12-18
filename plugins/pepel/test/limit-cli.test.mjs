import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimitCli } from "../src/adapters/bb/limit-cli.ts";
import { resolveBb } from "../src/adapters/bb/run-command.ts";

/** What `bb concurrency-limit status --json` printed on the maintainer's Mac. */
const STATUS = JSON.stringify({
  globalLimit: null,
  hostOverrides: [{ hostId: "host_qu7wvy3gxm", limit: 6 }],
  hosts: [
    { id: "host_qu7wvy3gxm", name: "MacBook Pro", status: "connected", availableParallelism: 18, automaticLimit: 18, effectiveLimit: 6, override: 6 },
  ],
});
const second = { id: "host_other00001", name: "Build box", status: "connected", availableParallelism: 8, automaticLimit: 8, effectiveLimit: 8, override: null };

/** A runner that answers with `result` (or throws it) and records its calls. */
function runner(result) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    if (result instanceof Error) throw result;
    return result;
  };
  return { run, calls };
}
const ok = (stdout) => ({ code: 0, stdout, stderr: "" });

test("read returns the host's override, effective and automatic limits", async () => {
  const { run, calls } = runner(ok(STATUS));
  const cli = createLimitCli(run, "/opt/bb", () => "");
  assert.deepEqual(await cli.read(), { hostId: "host_qu7wvy3gxm", override: 6, effective: 6, automatic: 18 });
  assert.deepEqual(calls, [["/opt/bb", "concurrency-limit", "status", "--json"]]);
});

test("a host with no override reads as null override", async () => {
  const status = JSON.stringify({ globalLimit: 4, hostOverrides: [], hosts: [second] });
  const cli = createLimitCli(runner(ok(status)).run, "bb", () => "");
  assert.deepEqual(await cli.read(), { hostId: "host_other00001", override: null, effective: 8, automatic: 8 });
});

test("a failed, unreadable or thrown status reads as null", async () => {
  for (const result of [{ code: 1, stdout: STATUS, stderr: "boom" }, ok("not json"), ok('{"hosts":"x"}'), new Error("spawn bb ENOENT")]) {
    assert.equal(await createLimitCli(runner(result).run, "bb", () => "").read(), null);
  }
});

test("with several hosts the configured one is used, and none without a choice", async () => {
  const both = JSON.stringify({ globalLimit: null, hostOverrides: [], hosts: [JSON.parse(STATUS).hosts[0], second] });
  assert.equal(await createLimitCli(runner(ok(both)).run, "bb", () => "").read(), null);
  const chosen = await createLimitCli(runner(ok(both)).run, "bb", () => "host_other00001").read();
  assert.equal(chosen.hostId, "host_other00001");
  assert.equal(await createLimitCli(runner(ok(both)).run, "bb", () => "host_missing0001").read(), null);
});

test("set writes the host override and reports whether bb accepted it", async () => {
  const accepted = runner(ok("{}"));
  assert.equal(await createLimitCli(accepted.run, "bb", () => "").set("host_qu7wvy3gxm", 5), true);
  assert.deepEqual(accepted.calls, [["bb", "concurrency-limit", "host", "host_qu7wvy3gxm", "5", "--json"]]);
  assert.equal(await createLimitCli(runner({ code: 2, stdout: "", stderr: "no" }).run, "bb", () => "").set("host_qu7wvy3gxm", 5), false);
  assert.equal(await createLimitCli(runner(new Error("gone")).run, "bb", () => "").set("host_qu7wvy3gxm", 5), false);
});

test("set refuses anything that is not a host id and a whole limit from 0 to 999", async () => {
  const { run, calls } = runner(ok("{}"));
  const cli = createLimitCli(run, "bb", () => "");
  for (const [host, limit] of [["host_qu7wvy3gxm", 1.5], ["host_qu7wvy3gxm", -1], ["host_qu7wvy3gxm", 1000], ["host_qu7wvy3gxm", Number.NaN], ["--help", 3], ["host x", 3]]) {
    assert.equal(await cli.set(host, limit), false);
  }
  assert.deepEqual(calls, []);
});

test("setAuto hands the host's limit back to BB and reports whether bb accepted it", async () => {
  const accepted = runner(ok("{}"));
  assert.equal(await createLimitCli(accepted.run, "bb", () => "").setAuto("host_abcd1234"), true);
  assert.deepEqual(accepted.calls, [["bb", "concurrency-limit", "host", "host_abcd1234", "auto", "--json"]]);
  assert.equal(await createLimitCli(runner({ code: 1, stdout: "", stderr: "no" }).run, "bb", () => "").setAuto("host_abcd1234"), false);
  assert.equal(await createLimitCli(runner(new Error("gone")).run, "bb", () => "").setAuto("host_abcd1234"), false);
});

test("setAuto refuses anything that is not a host id, without running bb", async () => {
  const { run, calls } = runner(ok("{}"));
  const cli = createLimitCli(run, "bb", () => "");
  for (const host of ["bad id", "--help", "", "host_"]) assert.equal(await cli.setAuto(host), false);
  assert.deepEqual(calls, []);
});

test("bb is found through BB_CLI, then the known install paths, then PATH", () => {
  const exists = (known) => (path) => known.includes(path);
  assert.equal(resolveBb({ BB_CLI: "/x/bb" }, "/Users/me", exists(["/x/bb", "/opt/homebrew/bin/bb"])), "/x/bb");
  assert.equal(resolveBb({ BB_CLI: "/x/bb" }, "/Users/me", exists(["/opt/homebrew/bin/bb"])), "/opt/homebrew/bin/bb");
  assert.equal(resolveBb({}, "/Users/me", exists(["/usr/local/bin/bb"])), "/usr/local/bin/bb");
  assert.equal(resolveBb({}, "/Users/me", exists([])), "bb");
});
