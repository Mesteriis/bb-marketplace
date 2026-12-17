/** Collecting, keeping and exporting the usage summary, and taking a stack sample, over fakes. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { MIGRATIONS } from "../lib/store.ts";
import { createStackSampler } from "../src/adapters/bb/stack-sampler.ts";
import { createUsageService } from "../src/adapters/bb/usage-service.ts";
import { createUsageStore } from "../src/adapters/bb/usage-store.ts";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 17, 19, 30);
const MIB = 1_048_576;
const APP = "/Applications/dev/bb.app/Contents";
const SERVER = `${APP}/MacOS/bb --use-system-ca ${APP}/Resources/app.asar.unpacked/node_modules/bb-app/server/dist/index.js`;
const SAMPLE_REPORT = readFileSync(new URL("./fixtures/sample-node.txt", import.meta.url), "utf8");

const plugin = (id, count, totalMs, errorCount = 0) => ({ id, name: id, status: "running", count, totalMs, maxMs: 50, errorCount });
const tokenEvent = (totalTokens) => ({
  tokenUsage: {
    total: { totalTokens, inputTokens: totalTokens - 1_000, cachedInputTokens: 500, outputTokens: 1_000 },
    last: { totalTokens: 2_000 },
  },
});
const contextEvent = { contextWindowUsage: { estimated: false, modelContextWindow: 200_000, usedTokens: 50_000 } };

function openStore() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createUsageStore(db);
}

/** A service over fakes; `state` is what the fakes answer with, and can be changed between calls. */
function setup(over = {}) {
  const state = {
    now: NOW,
    processes: [
      { pid: 1161, argv: SERVER, cpuPercent: 62, rssBytes: 1000 * MIB, cpuMs: 5_000 },
      { pid: 5, argv: "/usr/bin/ssh host", cpuPercent: 90, rssBytes: MIB, cpuMs: 1 },
    ],
    plugins: [plugin("a", 100, 2_000), plugin("b", 10, 9_000)],
    threads: [
      { id: "thr_aaaaaaaa", title: "A", updatedAt: NOW - HOUR },
      { id: "thr_bbbbbbbb", title: "B", updatedAt: NOW - 25 * HOUR },
      { id: "thr_cccccccc", title: "C", updatedAt: NOW - 2 * HOUR },
    ],
    load: [
      { threadId: "thr_cccccccc", cpu: 12, memBytes: 100 * MIB },
      { threadId: "thr_dddddddd", cpu: 3, memBytes: 50 * MIB },
    ],
    events: {
      "thr_aaaaaaaa": { tokens: tokenEvent(900_000), context: contextEvent },
      "thr_cccccccc": { tokens: tokenEvent(40_000), context: null },
    },
    asked: [],
    ...over,
  };
  const dir = mkdtempSync(join(tmpdir(), "pepel-usage-"));
  const store = openStore();
  const service = createUsageService({
    timeZone: "UTC",
    store,
    sources: {
      readProcesses: async () => state.processes,
      readPlugins: async () => state.plugins,
      listThreads: async () => state.threads,
      threadLoad: async () => state.load,
      async latestEvent(threadId, kind) {
        state.asked.push(`${threadId}:${kind}`);
        const found = state.events[threadId];
        if (found === "fail") throw new Error("boom");
        return found?.[kind] ?? null;
      },
    },
    stacks: over.stacks ?? null,
    exportDir: dir,
    now: () => state.now,
  });
  return { state, service, dir, store };
}

test("a snapshot holds BB's processes, the plugins and the threads active in the last day", async () => {
  const { service, state } = setup();
  const snapshot = await service.collect();
  assert.equal(snapshot.at, NOW);
  assert.deepEqual(snapshot.processes, [
    { role: "server", count: 1, cpuPercent: 62, rssBytes: 1000 * MIB, cpuMs: 5_000, topPid: 1161 },
  ]);
  assert.deepEqual(snapshot.plugins.map((row) => [row.id, row.totalMs, row.delta]), [["b", 9_000, null], ["a", 2_000, null]]);
  assert.deepEqual(snapshot.threads, [
    {
      threadId: "thr_cccccccc", title: "C", cpu: 12, memBytes: 100 * MIB,
      tokens: { totalTokens: 40_000, inputTokens: 39_000, cachedInputTokens: 500, outputTokens: 1_000, lastTurnTokens: 2_000 },
      context: null,
    },
    { threadId: "thr_dddddddd", title: null, cpu: 3, memBytes: 50 * MIB, tokens: null, context: null },
    {
      threadId: "thr_aaaaaaaa", title: "A", cpu: null, memBytes: null,
      tokens: { totalTokens: 900_000, inputTokens: 899_000, cachedInputTokens: 500, outputTokens: 1_000, lastTurnTokens: 2_000 },
      context: { usedTokens: 50_000, windowTokens: 200_000, percent: 25, compactAtTokens: null, estimated: false },
    },
  ]);
  // The thread untouched for 25 hours and running nothing is never asked about.
  assert.equal(state.asked.some((entry) => entry.startsWith("thr_bbbbbbbb")), false);
});

test("the second snapshot shows what each plugin added since the first", async () => {
  const { service, state } = setup();
  await service.collect();
  state.now = NOW + 10 * 60_000;
  state.plugins = [plugin("a", 130, 2_600, 2), plugin("b", 10, 9_000)];
  const snapshot = await service.collect();
  assert.equal(snapshot.previousAt, NOW);
  assert.deepEqual(snapshot.plugins.map((row) => [row.id, row.delta]), [
    ["b", { count: 0, totalMs: 0, errorCount: 0 }],
    ["a", { count: 30, totalMs: 600, errorCount: 2 }],
  ]);
  assert.deepEqual(service.latest(), snapshot);
});

test("before the first collect there is no snapshot", () => {
  assert.equal(setup().service.latest(), null);
});

test("what cannot be read is left out and said, not guessed", async () => {
  const { service } = setup({ plugins: null, events: { "thr_aaaaaaaa": "fail" } });
  const snapshot = await service.collect();
  assert.equal(snapshot.plugins, null);
  assert.equal(snapshot.threads.find((thread) => thread.threadId === "thr_aaaaaaaa").tokens, null);
  assert.deepEqual(snapshot.notes, [
    "Tokens and context are read for threads active in the last 24 hours, 40 at most.",
    "Tokens could not be read for 1 thread.",
  ]);
});

test("a full page of threads from BB is said to be possibly incomplete", async () => {
  const threads = Array.from({ length: 200 }, (_, index) => ({ id: `thr_${String(index).padStart(8, "0")}`, title: null, updatedAt: NOW - 30 * HOUR }));
  const { service } = setup({ threads, load: [], events: {} });
  assert.deepEqual((await service.collect()).notes, [
    "Tokens and context are read for threads active in the last 24 hours, 40 at most.",
    "BB listed 200 threads, which is all it lists at once; threads beyond them are not covered.",
  ]);
});

test("only the 40 most recently active threads are asked for tokens", async () => {
  const threads = Array.from({ length: 45 }, (_, index) => ({
    id: `thr_${String(index).padStart(8, "0")}`, title: null, updatedAt: NOW - index * 60_000,
  }));
  const { service, state } = setup({ threads, load: [], events: {} });
  const snapshot = await service.collect();
  assert.equal(snapshot.threads.length, 40);
  assert.equal(state.asked.length, 80);
  assert.equal(state.asked.includes("thr_00000039:tokens"), true);
  assert.equal(state.asked.includes("thr_00000040:tokens"), false);
  assert.equal(snapshot.notes[1], "5 more threads were active in that time and are not listed.");
});

test("only the newest 50 snapshots are kept", async () => {
  const { service, state, store } = setup({ threads: [], load: [] });
  for (let index = 0; index < 53; index += 1) {
    state.now = NOW + index * 1_000;
    await service.collect();
  }
  assert.equal(store.count(), 50);
  assert.equal(service.latest().at, NOW + 52_000);
});

test("a stored row another build wrote in another shape is skipped, not shown broken", async () => {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  const store = createUsageStore(db);
  const good = { at: 1, processes: [], plugins: null, threads: [], notes: [] };
  store.save(good);
  db.prepare("INSERT INTO usage_snapshots (at, body) VALUES (?, ?)").run(2, JSON.stringify({ at: 2, processes: [{ role: "cli" }], plugins: null, threads: [], notes: [] }));
  db.prepare("INSERT INTO usage_snapshots (at, body) VALUES (?, ?)").run(3, "not json");
  db.prepare("INSERT INTO usage_stacks (at, body) VALUES (?, ?)").run(4, JSON.stringify({ at: 4, role: "server" }));
  assert.deepEqual(store.latestTwo(), [good]);
  assert.deepEqual(store.stacks(), []);
});

test("an export is anonymous unless titles are asked for", async () => {
  const { service, dir } = setup();
  await service.collect();
  const plain = await service.export({ titles: false });
  assert.deepEqual(readdirSync(dir).sort(), ["usage-20261217-193000.json", "usage-20261217-193000.md"]);
  const anonymous = readFileSync(plain.markdown, "utf8");
  assert.equal(plain.markdown, join(dir, "usage-20261217-193000.md"));
  const markdown = readFileSync(plain.markdown, "utf8");
  assert.equal(markdown.includes("| thr_aaaaaaaa |"), true);
  assert.equal(/\| [AC] \(thr_/.test(markdown), false);
  const json = JSON.parse(readFileSync(plain.json, "utf8"));
  assert.deepEqual(json.snapshot.threads.map((thread) => thread.title), [null, null, null]);
  assert.equal(/\/Applications\/|\/Users\/|\/var\/|\/tmp\/|"path"|"argv"/.test(JSON.stringify(json)), false);

  // The copy with titles gets its own files: the anonymous ones stay as they were written.
  const named = await service.export({ titles: true });
  assert.equal(named.markdown, join(dir, "usage-20261217-193000-titles.md"));
  assert.equal(readFileSync(named.markdown, "utf8").includes("| A (thr_aaaaaaaa) |"), true);
  assert.equal(readFileSync(plain.markdown, "utf8"), anonymous);
  assert.deepEqual(JSON.parse(readFileSync(plain.json, "utf8")).snapshot.threads.map((thread) => thread.title), [null, null, null]);
});

test("an export with nothing collected yet collects first", async () => {
  const { service } = setup();
  const files = await service.export({ titles: false });
  assert.equal(readFileSync(files.markdown, "utf8").startsWith("# Makosh Pepel usage, "), true);
});

/** A sampler whose `sample` program writes the recorded report to the file it is told to. */
function sampler(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pepel-stacks-"));
  const calls = [];
  const options = {
    platform: "darwin",
    uid: 501,
    dir,
    now: () => NOW,
    readProcesses: async () => [
      { pid: 1161, argv: SERVER, cpuPercent: 62, rssBytes: MIB, cpuMs: 1 },
      { pid: 5, argv: "/usr/bin/ssh host", cpuPercent: 1, rssBytes: MIB, cpuMs: 1 },
    ],
    async run(file, args) {
      calls.push([file, ...args]);
      if (file === "/bin/ps") return { code: 0, stdout: "  501\n", stderr: "" };
      writeFileSync(args[3], SAMPLE_REPORT);
      return { code: 0, stdout: "Sampling process…", stderr: "" };
    },
    ...over,
  };
  return { dir, calls, stacks: createStackSampler(options) };
}

test("a stack sample runs `sample` on a BB process and keeps the top of its stack", async () => {
  const { stacks, calls, dir } = sampler();
  const result = await stacks.sample(1161);
  const path = join(dir, "stacks-server-20261217-193000.txt");
  assert.deepEqual(calls, [
    ["/bin/ps", "-o", "uid=", "-p", "1161"],
    ["/usr/bin/sample", "1161", "10", "-file", path],
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(
    { at: result.sample.at, role: result.sample.role, pid: result.sample.pid, seconds: result.sample.seconds, path: result.sample.path },
    { at: NOW, role: "server", pid: 1161, seconds: 10, path },
  );
  assert.equal(result.sample.top.length, 13);
  assert.deepEqual(result.sample.top[3], {
    symbol: "v8::base::FastDtoa(double, v8::base::FastDtoaMode, int, v8::base::Vector<char>, int*, int*)",
    library: "node", count: 304, waiting: false,
  });
  assert.equal(result.sample.waitingSamples, 7506);
});

test("a process that is not BB's is never sampled", async () => {
  const { stacks, calls } = sampler();
  assert.deepEqual(await stacks.sample(5), { ok: false, error: "Process 5 is not one of BB's own processes." });
  assert.deepEqual(await stacks.sample(4242), { ok: false, error: "Process 4242 is not one of BB's own processes." });
  assert.deepEqual(calls, []);
});

test("a `bb` command, a thread's wrapper and a lookalike command line are never sampled", async () => {
  const rows = [
    { pid: 10, argv: `/opt/homebrew/bin/node ${APP}/Resources/app.asar.unpacked/node_modules/bb-app/host-daemon/dist/bb status`, cpuPercent: 1, rssBytes: MIB, cpuMs: 1 },
    { pid: 11, argv: `${APP}/MacOS/bb -e const { spawn } = require('node:child_process');`, cpuPercent: 1, rssBytes: MIB, cpuMs: 1 },
    { pid: 12, argv: `/usr/bin/less ${APP}/MacOS/bb --type=renderer`, cpuPercent: 1, rssBytes: MIB, cpuMs: 1 },
  ];
  const { stacks, calls } = sampler({ readProcesses: async () => rows });
  for (const pid of [10, 11, 12]) {
    assert.deepEqual(await stacks.sample(pid), { ok: false, error: `Process ${pid} is not one of BB's own processes.` });
  }
  assert.deepEqual(calls, []);
});

test("an owner that cannot be read is not taken for this user", async () => {
  for (const stdout of ["", "\n", "root\n", "501 502\n"]) {
    const { stacks, calls } = sampler({
      uid: 0,
      async run(file, args) {
        calls.push([file, ...args]);
        return { code: 0, stdout, stderr: "" };
      },
    });
    assert.deepEqual(await stacks.sample(1161), { ok: false, error: "Process 1161 belongs to another user." });
    assert.equal(calls.some((call) => call[0] === "/usr/bin/sample"), false);
  }
});

test("a pid that became another process while it was sampled gives no report", async () => {
  let reads = 0;
  const { stacks, dir } = sampler({
    readProcesses: async () => {
      reads += 1;
      return [{ pid: 1161, argv: SERVER, cpuPercent: 62, rssBytes: MIB, cpuMs: 1, key: reads === 1 ? "1161@Thu Dec 17 19:00:00 2026" : "1161@Thu Dec 17 19:30:05 2026" }];
    },
  });
  assert.deepEqual(await stacks.sample(1161), { ok: false, error: "Process 1161 ended while it was sampled." });
  assert.deepEqual(readdirSync(dir), []);
});

test("a stack sample never throws: what breaks comes back as a refusal", async () => {
  const broken = sampler({ readProcesses: async () => { throw new Error("ps: fork failed"); } });
  assert.deepEqual(await broken.stacks.sample(1161), { ok: false, error: "The stack sample failed: ps: fork failed" });
  // The sampler is free again after a failure.
  const unwritable = sampler({ dir: "/dev/null/nowhere" });
  assert.equal((await unwritable.stacks.sample(1161)).ok, false);
  assert.equal((await unwritable.stacks.sample(1161)).error.startsWith("The stack sample failed: "), true);

  const { service } = setup({ stacks: { sample: async () => { throw new Error("boom"); } } });
  assert.deepEqual(await service.sample(1161), { ok: false, error: "The stack sample failed: boom" });
});

test("a process of another user is never sampled", async () => {
  const { stacks, calls } = sampler({ uid: 502 });
  assert.deepEqual(await stacks.sample(1161), { ok: false, error: "Process 1161 belongs to another user." });
  assert.equal(calls.some((call) => call[0] === "/usr/bin/sample"), false);
});

test("one stack sample runs at a time", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { stacks } = sampler({
    async run(file, args) {
      if (file === "/bin/ps") return { code: 0, stdout: "501\n", stderr: "" };
      await held;
      writeFileSync(args[3], SAMPLE_REPORT);
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  const first = stacks.sample(1161);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await stacks.sample(1161), { ok: false, error: "A stack sample is already running." });
  release();
  assert.equal((await first).ok, true);
  assert.equal((await stacks.sample(1161)).ok, true);
});

test("a failed `sample` says why", async () => {
  const { stacks } = sampler({
    async run(file) {
      if (file === "/bin/ps") return { code: 0, stdout: "501\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "sample cannot examine process 1161 for unknown reasons\n" };
    },
  });
  assert.deepEqual(await stacks.sample(1161), { ok: false, error: "sample cannot examine process 1161 for unknown reasons" });
});

test("off macOS there are no stack samples", async () => {
  const { stacks, calls } = sampler({ platform: "linux" });
  assert.deepEqual(await stacks.sample(1161), { ok: false, error: "Stack samples need macOS." });
  assert.deepEqual(calls, []);
});

test("only the newest five stack reports stay on disk", async () => {
  let now = NOW;
  const { stacks, dir } = sampler({ now: () => now });
  for (let index = 0; index < 7; index += 1) {
    now = NOW + index * 60_000;
    assert.equal((await stacks.sample(1161)).ok, true);
  }
  assert.deepEqual(readdirSync(dir).sort(), [
    "stacks-server-20261217-193200.txt", "stacks-server-20261217-193300.txt", "stacks-server-20261217-193400.txt",
    "stacks-server-20261217-193500.txt", "stacks-server-20261217-193600.txt",
  ]);
});

test("a stack sample taken through the service is kept and exported", async () => {
  const { stacks } = sampler();
  const { service } = setup({ stacks });
  const result = await service.sample(1161);
  assert.equal(result.ok, true);
  assert.deepEqual(service.stackSamples().map((sample) => [sample.role, sample.pid, sample.top.length]), [["server", 1161, 13]]);
  const files = await service.export({ titles: false });
  const markdown = readFileSync(files.markdown, "utf8");
  assert.equal(markdown.includes("## Stack sample: Server, 10 s at 2026-12-17 19:30"), true);
  assert.equal(markdown.includes("| __psynch_cvwait | libsystem_kernel.dylib | 5004 | waiting |"), true);
  // The report's path names the user's directory; neither exported file carries it.
  assert.equal(markdown.includes(tmpdir()), false);
  const json = readFileSync(files.json, "utf8");
  assert.equal(json.includes(tmpdir()) || json.includes('"path"'), false);
  assert.deepEqual(JSON.parse(json).stacks.map((stack) => [stack.role, stack.pid, stack.top.length]), [["server", 1161, 13]]);
});

test("without a sampler a stack sample is refused", async () => {
  assert.deepEqual(await setup().service.sample(1161), { ok: false, error: "Stack samples are not available here." });
});
