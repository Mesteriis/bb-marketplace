// S25: the shared provider invariants, as far as they are visible from outside, against a real sshd through the
// Commander of a LIVE BB stand (owner RPC over the stand's HTTP API). It never talks to Remote Hub directly: hub_sftp_*
// answers only another plugin's backend. Invariants that exist only at the provider level are listed at the end as
// MOCK-ONLY and are covered by src/adapters/bb/provider-conformance.test.ts (SftpProvider on the Remote Hub mock).
//
//   node tests/stands/sftp/live-conformance.mjs <stand dir>
//
// Needs in the stand dir: bb-url, profile-id (a key profile with a write grant, as in the 2a/S22 stands), source/
// (writable), and host-confirmed containing "coordinator-confirmed" (the owner's go-ahead). It creates and removes
// /home/fixture/in/conformance-<uuid> on the server and source/conformance-<uuid> locally, and nothing else.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

if (!process.argv[2]) throw new Error("usage: live-conformance.mjs <stand dir>");
const stand = await realpath(process.argv[2]);
assert.match(stand, /^\/private\/tmp\/commander-2a-[gv]\.[A-Za-z0-9]{8}$/, "not a Commander stand directory");
assert.equal((await readFile(join(stand, "host-confirmed"), "utf8")).trim(), "coordinator-confirmed", "no go-ahead");
const base = (await readFile(join(stand, "bb-url"), "utf8")).trim();
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const profileId = (await readFile(join(stand, "profile-id"), "utf8")).trim();
const sftp = "sftp:" + profileId;

async function cmd(method, input) {
  const response = await fetch(`${base}/api/v1/plugins/makosh-commander/rpc/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input), signal: AbortSignal.timeout(60_000),
  });
  const body = await response.json();
  if (!response.ok || body.ok !== true) {
    throw Object.assign(new Error(`${method}: ${body.message ?? body.error?.message ?? response.status}`), { status: response.status, code: body.code ?? body.error?.code });
  }
  return body.result;
}
const path = (absolute) => ({ segments: absolute.split("/").filter(Boolean).map((t) => ({ t })) });
const ref = (endpoint, absolute) => ({ endpoint, path: path(absolute) });
const results = [];
const report = (status, check, detail = "") => { results.push(status); console.log(JSON.stringify({ status, check, ...(detail ? { detail } : {}) })); };
async function check(name, work) {
  try { await work(); report("PASS", name); } catch (error) { report("FAIL", name, String(error?.message ?? error).slice(0, 400)); }
}

async function terminal(jobId) {
  for (let i = 0; i < 1200; i++) {
    const job = await cmd("job_get", { jobId });
    if (job && ["completed", "failed", "cancelled", "unknown", "awaiting_decision"].includes(job.state)) return job;
    await wait(100);
  }
  throw new Error("job did not reach a terminal state");
}
async function run(input) {
  const plan = await cmd("plan_create", { newName: null, targetDir: null, sources: [], conflictPolicy: "ask", verify: "size", ...input });
  return terminal((await cmd("plan_run", { planId: plan.id, digest: plan.digest })).id);
}
const names = async (dir) => {
  const found = [];
  let cursor = null;
  do {
    const page = await cmd("dir_list", { ref: dir, cursor, limit: 1000 });
    found.push(...page.entries.map((entry) => ("t" in entry.name ? entry.name.t : "b:" + entry.name.b)));
    cursor = page.cursor;
  } while (cursor !== null);
  return found;
};
const text = async (r) => (await cmd("file_read", { ref: r, length: 4096, mode: "text" })).view.text;
const refused = async (promise) => { try { await promise; } catch (error) { return error; } throw new Error("expected a refusal"); };

const local = (await cmd("endpoints_list", {})).endpoints.find((item) => item.provider === "local").id;
const unique = randomUUID();
const localDir = join(stand, "source", "conformance-" + unique);
const remoteRoot = "/home/fixture/in";
const remoteDir = remoteRoot + "/conformance-" + unique;
const remote = ref(sftp, remoteDir);
await mkdir(localDir, { recursive: true });

try {
  const made = await run({ kind: "mkdir", targetDir: ref(sftp, remoteRoot), newName: { t: "conformance-" + unique } });
  assert.equal(made.state, "completed", "could not create the remote directory");

  await check("stat of an entry that does not exist is null", async () => {
    assert.equal(await cmd("entry_stat", { ref: ref(sftp, remoteDir + "/missing") }), null);
  });

  await check("lists 1005 entries page by page (at most 1000 a page, a cursor, each exactly once)", async () => {
    const many = join(localDir, "many");
    await mkdir(many);
    for (let i = 0; i < 1005; i++) await mkdir(join(many, "d" + String(i).padStart(4, "0")));
    const job = await run({ kind: "copy", sources: [ref(local, many)], targetDir: remote });
    assert.equal(job.state, "completed", JSON.stringify(job.error));
    const first = await cmd("dir_list", { ref: ref(sftp, remoteDir + "/many"), cursor: null, limit: 1000 });
    assert.ok(first.entries.length <= 1000 && first.cursor !== null, "first page must be capped with a cursor");
    const all = await names(ref(sftp, remoteDir + "/many"));
    assert.equal(all.length, 1005);
    assert.equal(new Set(all).size, 1005);
  });

  await check("keeps Unicode in NFD form and a 255-byte name exactly", async () => {
    const nfd = "é.txt";
    const long = "я".repeat(127) + "a";
    assert.equal(Buffer.byteLength(long), 255);
    const dir = join(localDir, "names");
    await mkdir(dir);
    await writeFile(join(dir, nfd), "1");
    await writeFile(join(dir, long), "2");
    const job = await run({ kind: "copy", sources: [ref(local, join(dir, nfd)), ref(local, join(dir, long))], targetDir: remote });
    assert.equal(job.state, "completed", JSON.stringify(job.error));
    const listed = await names(remote);
    assert.ok(listed.includes(nfd), "NFD name changed");
    assert.ok(listed.includes(long), "255-byte name changed");
    assert.equal(await text(ref(sftp, remoteDir + "/" + long)), "2");
  });

  await check("read with a stale expect is refused as changed_since_plan; with the current version it reads", async () => {
    const file = ref(sftp, remoteDir + "/" + "я".repeat(127) + "a");
    const current = await cmd("file_read", { ref: file, length: 1, mode: "text" });
    const stale = { size: String(Number(current.version.size) + 1), mtimeNs: current.version.mtimeNs };
    const error = await refused(cmd("file_read", { ref: file, length: 1, mode: "text", expect: stale }));
    assert.ok(error.status === 409 || /changed_since_plan/.test(error.message), error.message);
    const again = await cmd("file_read", { ref: file, length: 1, mode: "text", expect: current.version });
    assert.equal(again.view.text, "2");
  });

  const source = join(localDir, "a.txt");
  const target = ref(sftp, remoteDir + "/a.txt");
  await check("the first replacement on SFTP passes: overwrite replaces the target atomically, no temp is left", async () => {
    await writeFile(source, "old");
    assert.equal((await run({ kind: "copy", sources: [ref(local, source)], targetDir: remote })).state, "completed");
    await writeFile(source, "newer");
    const job = await run({ kind: "copy", sources: [ref(local, source)], targetDir: remote, conflictPolicy: "overwrite" });
    assert.equal(job.state, "completed", JSON.stringify(job.error));
    assert.equal(await text(target), "newer");
    assert.deepEqual((await names(remote)).filter((name) => name.endsWith(".part")), []);
  });

  await check("a target that exists is a conflict under policy ask: nothing is written, cancel leaves the target as it was", async () => {
    await writeFile(source, "third");
    const job = await run({ kind: "copy", sources: [ref(local, source)], targetDir: remote, conflictPolicy: "ask" });
    assert.equal(job.state, "awaiting_decision", job.state);
    assert.equal(job.pendingConflict?.reason, "exists");
    await cmd("job_cancel", { jobId: job.id });
    assert.equal(await text(target), "newer");
    assert.deepEqual((await names(remote)).filter((name) => name.endsWith(".part")), []);
  });

  await check("rename onto an existing name is a conflict, nothing is overwritten; onto a free name it renames", async () => {
    const clash = await run({ kind: "rename", sources: [target], newName: { t: "e\u0301.txt" } });
    assert.equal(clash.state, "awaiting_decision", clash.state);
    assert.equal(clash.pendingConflict?.reason, "exists");
    await cmd("job_cancel", { jobId: clash.id });
    assert.equal(await text(ref(sftp, remoteDir + "/e\u0301.txt")), "1");
    assert.equal(await text(target), "newer");
    const job = await run({ kind: "rename", sources: [target], newName: { t: "renamed.txt" } });
    assert.equal(job.state, "completed", JSON.stringify(job.error));
    assert.equal(await cmd("entry_stat", { ref: target }), null);
    assert.equal(await text(ref(sftp, remoteDir + "/renamed.txt")), "newer");
  });

  await check("a directory with children is deleted children first and nothing is left", async () => {
    const job = await run({ kind: "delete", sources: [ref(sftp, remoteDir + "/many")] });
    assert.equal(job.state, "completed", JSON.stringify(job.error));
    assert.equal(await cmd("entry_stat", { ref: ref(sftp, remoteDir + "/many") }), null);
  });
} finally {
  const cleanup = await run({ kind: "delete", sources: [remote] }).catch((error) => ({ state: "failed", error: error.message }));
  const gone = cleanup.state === "completed" && (await cmd("entry_stat", { ref: remote }).catch(() => "unreadable")) === null;
  report(gone ? "PASS" : "FAIL", "the run's own remote directory is removed", gone ? "" : JSON.stringify(cleanup.error ?? cleanup.state));
  await rm(localDir, { recursive: true, force: true });
}

for (const item of [
  "declares exactly the expected capabilities",
  "openWrite is exclusive (a second open of the same temp name is already_exists)",
  "removing a non-empty directory is refused by the provider itself (the plan deletes children first, so it is not reachable here)",
  "a call that is already cancelled sends no new request; a read cancelled in flight sends no further request (S19b covered cancel live)",
  "rename with a stale expectTarget fingerprint (the plan never builds one)",
  "a missing capability is refused as unsupported (SFTP declares all of write, mkdir, rename, remove)",
  "the commit of a replacement is atomic or refused as unsupported/capability_atomicReplace (needs a server without posix-rename)",
]) console.log(JSON.stringify({ status: "MOCK-ONLY", check: item }));

const failed = results.filter((status) => status === "FAIL").length;
console.log(JSON.stringify({ status: failed === 0 ? "PASS" : "FAIL", summary: { checks: results.length, failed } }));
process.exit(failed === 0 ? 0 : 1);
