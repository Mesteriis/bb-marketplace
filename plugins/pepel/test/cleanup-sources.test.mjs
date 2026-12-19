import assert from "node:assert/strict";
import { test } from "node:test";
import { createDockerSources } from "../src/adapters/bb/cleanup/docker.ts";
import { createStorageSource, createTerminalsSource } from "../src/adapters/bb/cleanup/bb-resources.ts";
import { createProcessesSource, createRuntimesSource } from "../src/adapters/bb/cleanup/threads.ts";
import { createMemoryFree } from "../src/adapters/bb/cleanup/memory.ts";
import { createFinishedSubthreadsSource } from "../src/adapters/bb/cleanup/finished-subthreads.ts";

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "boom", code = 1) => ({ code, stdout: "", stderr });
const lines = (...rows) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

/**
 * A runner scripted by command line: `script` maps the joined arguments (or
 * a prefix of them) to a result, a thrown Error, or a function of the args.
 */
function scripted(script) {
  const calls = [];
  const run = async (file, args) => {
    const line = args.join(" ");
    calls.push(`${file} ${line}`);
    const key = Object.keys(script).find((entry) => line === entry || line.startsWith(`${entry} `));
    if (key === undefined) throw new Error(`unscripted: ${file} ${line}`);
    const result = typeof script[key] === "function" ? script[key](args) : script[key];
    if (result instanceof Error) throw result;
    return result;
  };
  return { run, calls };
}

const A = `sha256:${"a".repeat(64)}`;
const B = `sha256:${"b".repeat(64)}`;
const C = `sha256:${"c".repeat(64)}`;
/** Container ids as `docker ps -aq --no-trunc` prints them. */
const K1 = "1".repeat(64);
const K2 = "2".repeat(64);
const DF = lines(
  { Type: "Images", Reclaimable: "53.06GB (68%)", Size: "77.63GB" },
  { Type: "Build Cache", Reclaimable: "20.72GB", Size: "59.11GB" },
);
const IMAGES = lines(
  { ID: A, Repository: "ubuntu", Tag: "24.04", Size: "141MB", CreatedSince: "2 days ago" },
  { ID: B, Repository: "<none>", Tag: "<none>", Size: "1.2GB", CreatedSince: "3 weeks ago" },
  { ID: C, Repository: "postgres", Tag: "17", Size: "438MB", CreatedSince: "2 months ago" },
);
const docker = (script, days = 7) => {
  const runner = scripted(script);
  const [cache, images] = createDockerSources(runner.run, "docker", async () => ({ dockerUnusedDays: days }));
  return { cache, images, calls: runner.calls };
};

test("the build cache is one preselected row with what Docker says is reclaimable", async () => {
  const { cache } = docker({ "system df --format json": ok(DF) });
  assert.deepEqual(await cache.collect(), {
    kind: "docker-cache",
    unavailable: null,
    rows: [{
      id: "docker-cache", kind: "docker-cache", title: "Docker build cache",
      detail: "Removes entries not used for 7 days or more; up to this much in all.",
      bytes: 20_720_000_000, preselected: true, skipped: null, fingerprint: "docker-cache:7",
    }],
  });
});

test("an empty build cache lists nothing", async () => {
  const { cache } = docker({ "system df --format json": ok(lines({ Type: "Build Cache", Reclaimable: "0B", Size: "0B" })) });
  assert.deepEqual((await cache.collect()).rows, []);
});

test("pruning the cache keeps entries younger than the configured days, and never passes --all", async () => {
  const { cache, calls } = docker({ "system df --format json": ok(DF), "builder prune": ok("ID\tRECLAIMABLE\nTotal reclaimed space: 18.4GB\n") });
  const [row] = (await cache.collect()).rows;
  assert.deepEqual(await cache.apply(row), { ok: true, detail: "Total reclaimed space: 18.4GB" });
  assert.equal(calls.at(-1), "docker builder prune --force --filter until=168h");
  const none = docker({ "builder prune": ok("") }, 0);
  await none.cache.apply(row);
  assert.equal(none.calls.at(-1), "docker builder prune --force");
});

test("images no container uses are listed; only untagged ones are preselected", async () => {
  const { images } = docker({
    "image ls --no-trunc --format json": ok(IMAGES),
    "ps -aq --no-trunc": ok(`${K1}\n${K2}\n`),
    [`inspect --format {{.Image}} ${K1} ${K2}`]: ok(`${C}\n${C}\n`),
  });
  const report = await images.collect();
  assert.equal(report.unavailable, null);
  assert.equal(report.note, undefined, "Docker's own total is asked for separately and was not scripted here");
  assert.deepEqual(report.rows, [
    { id: "image:ubuntu:24.04", kind: "docker-images", title: "ubuntu:24.04", detail: "created 2 days ago", bytes: 141_000_000, preselected: false, skipped: null, fingerprint: A },
    { id: `image:${B}`, kind: "docker-images", title: "untagged bbbbbbbbbbbb", detail: "created 3 weeks ago", bytes: 1_200_000_000, preselected: true, skipped: null, fingerprint: B },
  ]);
});

test("the images' sizes are not summed: Docker's own reclaimable figure is the note", async () => {
  const { images } = docker({ "image ls --no-trunc --format json": ok(IMAGES), "ps -aq --no-trunc": ok(""), "system df --format json": ok(DF) });
  const report = await images.collect();
  assert.equal(report.note, "Docker counts 53.1 GB reclaimable across unused images; they share layers, so the sizes below add up to more.");
  assert.equal(report.rows.length, 3);
});

test("an image pulled by digest keeps its name and is not preselected", async () => {
  const D = `sha256:${"d".repeat(64)}`;
  const { images } = docker({
    "image ls --no-trunc --format json": ok(lines({ ID: D, Repository: "postgres", Tag: "<none>", Size: "438MB", CreatedSince: "5 weeks ago" })),
    "ps -aq --no-trunc": ok(""),
  });
  const [row] = (await images.collect()).rows;
  assert.deepEqual([row.id, row.title, row.preselected], [`image:${D}`, "postgres@dddddddddddd", false]);
});

test("changing the cache's age setting after the plan was shown makes the row stale", async () => {
  const seven = docker({ "system df --format json": ok(DF) }, 7);
  const zero = docker({ "system df --format json": ok(DF) }, 0);
  assert.equal((await seven.cache.collect()).rows[0].fingerprint, "docker-cache:7");
  assert.equal((await zero.cache.collect()).rows[0].fingerprint, "docker-cache:0");
});

test("with no containers at all nothing is inspected and every image is listed", async () => {
  const { images, calls } = docker({ "image ls --no-trunc --format json": ok(IMAGES), "ps -aq --no-trunc": ok("") });
  assert.equal((await images.collect()).rows.length, 3);
  assert.equal(calls.some((call) => call.includes("inspect")), false);
});

test("an image is removed by tag or by id, never forced; Docker's refusal is the row's failure", async () => {
  const { images, calls } = docker({
    "image ls --no-trunc --format json": ok(IMAGES),
    "ps -aq --no-trunc": ok(""),
    "image rm ubuntu:24.04": ok("Untagged: ubuntu:24.04\n"),
    [`image rm ${B}`]: fail("Error response from daemon: conflict: unable to delete (must be forced) - image is being used by stopped container 1f2e\n"),
  });
  const [tagged, untagged] = (await images.collect()).rows;
  assert.deepEqual(await images.apply(tagged), { ok: true, detail: null });
  assert.deepEqual(await images.apply(untagged), {
    ok: false,
    detail: "Error response from daemon: conflict: unable to delete (must be forced) - image is being used by stopped container 1f2e",
  });
  assert.deepEqual(calls.filter((call) => call.includes(" rm ")), ["docker image rm ubuntu:24.04", `docker image rm ${B}`]);
  assert.equal(calls.some((call) => /--force|-f\b/.test(call) && call.includes(" rm ")), false);
});

test("a row whose name could be read as an option is refused without running Docker", async () => {
  const { images, calls } = docker({});
  const row = { id: "image:--all", kind: "docker-images", title: "--all", detail: null, bytes: null, preselected: false, skipped: null, fingerprint: A };
  assert.equal((await images.apply(row)).ok, false);
  assert.deepEqual(calls, []);
});

test("without Docker both kinds read as unavailable and nothing throws", async () => {
  for (const result of [new Error("spawn docker ENOENT"), fail("Cannot connect to the Docker daemon")]) {
    const { cache, images } = docker({ "system df": result, "image ls": result, "ps -aq": result });
    for (const source of [cache, images]) {
      const report = await source.collect();
      assert.deepEqual([report.rows, report.unavailable], [[], "Docker is not installed or not running."]);
    }
  }
});

/* ---------------------------------------------------------------- BB */

const idle = async () => [{ id: "thr_idle000001", title: "Old experiment" }];

test("terminals of idle threads are listed, none preselected, and closed by id", async () => {
  const { run, calls } = scripted({
    "terminal list --thread thr_idle000001 --json": ok(JSON.stringify({ sessions: [
      { id: "term_abc123", title: "vite dev", status: "running", exitCode: null },
      { id: "term_def456", title: "zsh", status: "exited", exitCode: 0 },
    ] })),
    "terminal close term_abc123 --json": ok("{}"),
  });
  const source = createTerminalsSource(run, "bb", idle);
  const report = await source.collect();
  assert.deepEqual(report.rows, [
    { id: "terminal:term_abc123", kind: "terminals", title: "vite dev", detail: "Old experiment · running", bytes: null, preselected: false, skipped: null, fingerprint: "thr_idle000001:running" },
    { id: "terminal:term_def456", kind: "terminals", title: "zsh", detail: "Old experiment · exited", bytes: null, preselected: false, skipped: null, fingerprint: "thr_idle000001:exited" },
  ]);
  assert.deepEqual(await source.apply(report.rows[0]), { ok: true, detail: null });
  assert.equal(calls.at(-1), "bb terminal close term_abc123 --json");
});

test("a thread whose terminals cannot be listed is left out; the rest still list", async () => {
  const { run } = scripted({
    "terminal list --thread thr_bad0000001 --json": fail(),
    "terminal list --thread thr_idle000001 --json": ok(JSON.stringify({ sessions: [{ id: "term_abc123", title: "zsh", status: "running" }] })),
  });
  const source = createTerminalsSource(run, "bb", async () => [{ id: "thr_bad0000001", title: "x" }, { id: "thr_idle000001", title: "y" }]);
  assert.deepEqual((await source.collect()).rows.map((row) => row.id), ["terminal:term_abc123"]);
});

const usage = (over = {}) => JSON.stringify({ hosts: [{ hostId: "host_a1b2c3d4", report: {
  scannedAt: 1_794_761_477_372, orphanBytes: 4_000, orphanCount: 2, archivedFiles: { threadCount: 3, bytes: 7_839_744 }, ...over,
} }] });

test("storage lists orphans and archived threads' files from BB's last scan", async () => {
  const { run } = scripted({ "storage usage": ok(usage()) });
  const report = await createStorageSource(run, "bb", noWait).collect();
  assert.deepEqual(report.rows.map((row) => [row.id, row.title, row.bytes, row.preselected, row.fingerprint]), [
    ["storage:orphans:host_a1b2c3d4", "Orphaned thread storage (2)", 4_000, true, "2:4000"],
    ["storage:archived:host_a1b2c3d4", "Files of 3 archived threads", 7_839_744, false, "3:7839744"],
  ]);
  const empty = await createStorageSource(scripted({ "storage usage": ok(usage({ orphanBytes: 0, orphanCount: 0, archivedFiles: { threadCount: 0, bytes: 0 } })) }).run, "bb").collect();
  assert.deepEqual(empty.rows, []);
});

/** `bb storage usage` that answers with the next of `answers` each time; `--rescan` only records the call. */
function scans(answers, extra = {}) {
  const queue = [...answers];
  return scripted({
    "storage usage --machine host_a1b2c3d4 --rescan": ok("{}"),
    "storage usage": () => ok(queue.length > 1 ? queue.shift() : queue[0]),
    ...extra,
  });
}
const noWait = async () => undefined;

test("storage removes through bb's own commands, for that machine, with --yes, after a fresh scan", async () => {
  const fresh = usage({ scannedAt: 1_794_761_999_000 });
  const fresher = usage({ scannedAt: 1_794_762_999_000 });
  const { run, calls } = scans([usage(), usage(), fresh, fresh, fresher], { "storage remove-orphans": ok("{}"), "storage clear-archived-files": fail("busy") });
  const source = createStorageSource(run, "bb", noWait);
  const [orphans, archived] = (await source.collect()).rows;
  assert.deepEqual(await source.apply(orphans), { ok: true, detail: null });
  assert.equal(calls.at(-1), "bb storage remove-orphans --machine host_a1b2c3d4 --yes");
  assert.deepEqual(await source.apply(archived), { ok: false, detail: "busy" });
  assert.equal(calls.at(-1), "bb storage clear-archived-files --machine host_a1b2c3d4 --yes");
});

test("storage is left alone when the fresh scan shows something else, or never arrives", async () => {
  const grown = usage({ scannedAt: 1_794_761_999_000, archivedFiles: { threadCount: 4, bytes: 9_000_000 } });
  // Read for the list, read again as the scan to beat, then the fresh scan.
  const changed = scans([usage(), usage(), grown], { "storage clear-archived-files": ok("{}") });
  const source = createStorageSource(changed.run, "bb", noWait);
  const archived = (await source.collect()).rows[1];
  assert.deepEqual(await source.apply(archived), { ok: false, detail: "A fresh scan shows something else; check again." });
  const never = scans([usage()], { "storage remove-orphans": ok("{}") });
  const stuck = createStorageSource(never.run, "bb", noWait);
  const orphans = (await stuck.collect()).rows[0];
  assert.deepEqual(await stuck.apply(orphans), { ok: false, detail: "BB did not finish a fresh storage scan in time; check again." });
  for (const calls of [changed.calls, never.calls]) {
    assert.equal(calls.some((call) => /remove-orphans|clear-archived-files/.test(call)), false);
  }
});

test("unreadable storage usage is unavailable, not empty", async () => {
  for (const result of [fail(), ok("not json"), ok('{"hosts":3}')]) {
    const report = await createStorageSource(scripted({ "storage usage": result }).run, "bb").collect();
    assert.deepEqual([report.rows, report.unavailable], [[], "BB's storage usage could not be read."]);
  }
});

/* ----------------------------------------------------------- threads */

const plan = (targets) => ({ planId: "11111111-1111-4111-8111-111111111111", targets, excluded: [] });

test("work processes of idle threads are one row per thread, applied through a fresh kill plan", async () => {
  const applied = [];
  const source = createProcessesSource({
    idleThreads: idle,
    allowed: async () => true,
    preview: async () => plan([{ pid: 10, name: "node · vite", key: "10@Mon" }, { pid: 11, name: "esbuild", key: "11@Mon" }]),
    plan: async () => plan([{ pid: 10, name: "node · vite", key: "10@Mon" }, { pid: 11, name: "esbuild", key: "11@Mon" }]),
    apply: async (planId) => {
      applied.push(planId);
      return { terminated: 2, killed: 0, refused: 0 };
    },
  });
  const report = await source.collect();
  assert.deepEqual(report.rows, [{
    id: "processes:thr_idle000001", kind: "processes", title: "Old experiment", detail: "2 processes: node · vite, esbuild",
    bytes: null, preselected: false, skipped: null, fingerprint: "10@Mon,11@Mon",
  }]);
  assert.deepEqual(await source.apply(report.rows[0]), { ok: true, detail: "2 stopped" });
  assert.deepEqual(applied, ["11111111-1111-4111-8111-111111111111"]);
});

test("a thread with nothing to kill has no row; a refused signal fails the row; kill off hides the kind", async () => {
  const none = createProcessesSource({ idleThreads: idle, allowed: async () => true, preview: async () => plan([]), plan: async () => plan([]), apply: async () => ({ terminated: 0, killed: 0, refused: 0 }) });
  assert.deepEqual((await none.collect()).rows, []);
  const refused = createProcessesSource({
    idleThreads: idle, allowed: async () => true,
    preview: async () => plan([{ pid: 10, name: "node", key: "10@Mon" }]),
    plan: async () => plan([{ pid: 10, name: "node", key: "10@Mon" }]),
    apply: async () => ({ terminated: 0, killed: 1, refused: 1 }),
  });
  const [row] = (await refused.collect()).rows;
  assert.deepEqual(await refused.apply(row), { ok: false, detail: "1 stopped, 1 refused" });
  const off = createProcessesSource({ idleThreads: idle, allowed: async () => false, preview: async () => plan([]), plan: async () => plan([{ pid: 1, name: "x", key: "1@a" }]), apply: async () => ({ terminated: 0, killed: 0, refused: 0 }) });
  assert.deepEqual(await off.collect(), { kind: "processes", unavailable: "Killing thread processes is turned off (setting allowKill).", rows: [] });
});

const snapshot = {
  running: true, cliAvailable: true, appBytes: 1, runtimeBytes: 9,
  threads: [
    { id: "thr_idle000001", title: "Old experiment", environmentID: "env_1", status: "idle", busy: false, environmentHasRuntime: true },
    { id: "thr_recent0001", title: "Just finished", environmentID: "env_2", status: "idle", busy: false, environmentHasRuntime: true },
  ],
  runtimes: [
    { bytes: 5_000, threadIDs: ["thr_idle000001"], isMaintenance: false },
    { bytes: 4_000, threadIDs: ["thr_recent0001"], isMaintenance: false },
  ],
};

test("agent runtimes: only threads idle for the whole window, released one by one through PEPEL", async () => {
  const released = [];
  const source = createRuntimesSource({
    idleThreads: idle,
    read: async () => snapshot,
    release: async (target) => {
      released.push([target.threadId, target.environmentId]);
      return "released";
    },
    now: () => 1_000,
  });
  const report = await source.collect();
  assert.deepEqual(report.rows, [{
    id: "runtime:thr_idle000001", kind: "runtimes", title: "Old experiment", detail: "Agent runtime; PEPEL asks macOS to confirm.",
    bytes: 5_000, preselected: false, skipped: null, fingerprint: "env_1",
  }]);
  assert.deepEqual(await source.apply(report.rows[0]), { ok: true, detail: null });
  assert.deepEqual(released, [["thr_idle000001", "env_1"]]);
});

test("agent runtimes: a cancelled or retained release fails the row; without PEPEL the kind is unavailable", async () => {
  const retained = createRuntimesSource({ idleThreads: idle, read: async () => snapshot, release: async () => "cancelled", now: () => 1 });
  const [row] = (await retained.collect()).rows;
  assert.deepEqual(await retained.apply(row), { ok: false, detail: "cancelled" });
  const absent = createRuntimesSource({ idleThreads: idle, read: async () => null, release: async () => "released", now: () => 1 });
  assert.deepEqual(await absent.collect(), { kind: "runtimes", unavailable: "PEPEL is not installed, or does not see this BB.", rows: [] });
});

/* ------------------------------------------------------------ memory */

test("freeing memory previews without --yes, applies with it, and never passes --all", async () => {
  const { run, calls } = scripted({ "free --yes": ok("Freed 13.4 GB.\n"), free: ok("Memory now: 51 GB used.\nNothing was done.\n") });
  const memory = createMemoryFree(run, "pepel");
  assert.deepEqual(await memory.preview(), { available: true, text: "Memory now: 51 GB used.\nNothing was done." });
  assert.deepEqual(await memory.apply(), { ok: true, text: "Freed 13.4 GB." });
  assert.deepEqual(calls, ["pepel free", "pepel free --yes"]);
  const absent = createMemoryFree(scripted({ free: new Error("ENOENT") }).run, "pepel");
  assert.deepEqual(await absent.preview(), { available: false, text: "PEPEL is not installed." });
  assert.deepEqual(await absent.apply(), { ok: false, text: "PEPEL is not installed." });
});

test("a long PEPEL preview is cut with a visible mark, never silently", async () => {
  const long = `${"step\n".repeat(4000)}`;
  const memory = createMemoryFree(scripted({ free: ok(long) }).run, "pepel");
  const { text } = await memory.preview();
  assert.equal(text.length <= 12_100, true);
  assert.equal(text.endsWith("\n… PEPEL listed more than fits here; run `pepel free` in a terminal to see all of it."), true);
  const short = await createMemoryFree(scripted({ free: ok("one step\n") }).run, "pepel").preview();
  assert.equal(short.text, "one step");
});

// ---- finished subthreads ----------------------------------------------------

const MIN = 60_000;
const summary = (id, change = {}) => ({
  id, title: id, status: "idle", parentThreadId: null, updatedAt: 0, pinnedAt: null, queuedWork: "none",
  hasPendingInteraction: false, lastReadAt: null, latestAttentionAt: 0,
  activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 0, activePlanModeCount: 0, activeWorkflowCount: 0 },
  ...change,
});
const finishedSource = (threads, { archive = async () => ({ ok: true }), list } = {}) => {
  const archived = [];
  return {
    archived,
    source: createFinishedSubthreadsSource({
      list: list ?? (async () => ({ threads, complete: true })),
      archive: async (threadId) => (archived.push(threadId), archive(threadId)),
      now: () => 45 * MIN,
      minutes: async () => 30,
    }),
  };
};
const MAIN = summary("thr_m", { title: "Main", updatedAt: 45 * MIN });
const WORKING = summary("thr_w", { title: "W", parentThreadId: "thr_m", status: "active", updatedAt: 45 * MIN });
const DONE = summary("thr_s", { title: "S", parentThreadId: "thr_m" });

test("finished subthreads: only the idle subthread is listed, unticked, under its parent", async () => {
  const { source } = finishedSource([MAIN, WORKING, DONE]);
  assert.deepEqual(await source.collect(), {
    kind: "finished-subthreads",
    unavailable: null,
    rows: [{
      id: "finished:thr_s", kind: "finished-subthreads", title: "S", detail: "under Main · idle 45 min",
      bytes: null, preselected: false, skipped: null, fingerprint: "idle:0",
    }],
  });
});

test("finished subthreads: a subthread with an open child, background work or a queue is not listed; the longest idle comes first", async () => {
  const older = summary("thr_old", { title: "Old", parentThreadId: "thr_m", updatedAt: -10 * MIN });
  const parent = summary("thr_p", { title: "P", parentThreadId: "thr_m" });
  const child = summary("thr_c", { title: "C", parentThreadId: "thr_p", status: "active", updatedAt: 45 * MIN });
  const busy = summary("thr_b", { parentThreadId: "thr_m", activity: { activeBackgroundAgentCount: 0, activeBackgroundCommandCount: 1, activePlanModeCount: 0, activeWorkflowCount: 0 } });
  const queued = summary("thr_q", { parentThreadId: "thr_m", queuedWork: "failed" });
  const { source } = finishedSource([MAIN, DONE, older, parent, child, busy, queued]);
  assert.deepEqual((await source.collect()).rows.map((row) => row.id), ["finished:thr_old", "finished:thr_s"]);
});

test("finished subthreads: at most one hundred rows", async () => {
  const many = Array.from({ length: 130 }, (_, index) => summary(`thr_x${index}`, { parentThreadId: "thr_m" }));
  const { source } = finishedSource([MAIN, ...many]);
  assert.equal((await source.collect()).rows.length, 100);
});

test("finished subthreads: a failed or unread one carries its marks", async () => {
  const failed = summary("thr_f", { title: "F", parentThreadId: "thr_m", status: "error", lastReadAt: 5, latestAttentionAt: 9 });
  const { source } = finishedSource([MAIN, failed]);
  assert.equal((await source.collect()).rows[0].detail, "under Main · idle 45 min · failed · unread");
});

test("finished subthreads: applying archives that one thread once", async () => {
  const { source, archived } = finishedSource([MAIN, DONE]);
  const [row] = (await source.collect()).rows;
  assert.deepEqual(await source.apply(row), { ok: true, detail: "archived" });
  assert.deepEqual(archived, ["thr_s"]);
});

test("finished subthreads: a failing archive is the row's failure, not an exception", async () => {
  const { source } = finishedSource([MAIN, DONE], { archive: async () => { throw new Error("HTTP 503"); } });
  const [row] = (await source.collect()).rows;
  assert.deepEqual(await source.apply(row), { ok: false, detail: "HTTP 503" });
});

test("finished subthreads: a list that cannot be read is unavailable, not a throw", async () => {
  const { source } = finishedSource([], { list: async () => { throw new Error("HTTP 503"); } });
  assert.deepEqual(await source.collect(), { kind: "finished-subthreads", unavailable: "BB's threads could not be listed.", rows: [] });
});

test("finished subthreads: a subthread whose parent is no longer listed is still offered, under an archived thread", async () => {
  const orphan = summary("thr_o", { title: "O", parentThreadId: "thr_gone" });
  const { source } = finishedSource([MAIN, orphan]);
  assert.equal((await source.collect()).rows[0].detail, "under an archived thread · idle 45 min");
});

test("finished subthreads: a list read only in part is unavailable, not a list of guesses", async () => {
  const { source } = finishedSource([], { list: async () => ({ threads: [MAIN, DONE], complete: false }) });
  assert.deepEqual(await source.collect(), {
    kind: "finished-subthreads", unavailable: "The thread list could not be read completely.", rows: [],
  });
});

test("finished subthreads: the source asks for a fresh look at every row", () => {
  assert.equal(finishedSource([]).source.fresh, true);
});
