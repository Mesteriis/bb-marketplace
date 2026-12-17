/** The usage summary through the loaded plugin: RPC, CLI and the read-only agent tool. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createHotspot } from "../server.ts";

const MIB = 1_048_576;
const APP = "/Applications/dev/bb.app/Contents";
const SERVER = `${APP}/MacOS/bb --use-system-ca ${APP}/Resources/app.asar.unpacked/node_modules/bb-app/server/dist/index.js`;
const THREAD = "thr_busythread1";

const run = (tool, input) =>
  tool.execute(tool.parse(input).value, { threadId: "thr_caller0000", projectId: "proj_x", signal: new AbortController().signal });

async function load(over = {}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel" });
  const asked = [];
  harness.sdk.stub("threads.get", async ({ threadId }) => ({ id: threadId, title: "Busy build", status: "idle" }));
  harness.sdk.stub("threads.list", async () => [
    { id: THREAD, title: "Busy build", status: "active", updatedAt: Date.now() - 60_000, activity: {} },
    { id: "thr_oldthread01", title: "Old", status: "idle", updatedAt: Date.now() - 30 * 3_600_000, activity: {} },
  ]);
  harness.sdk.stub("threads.events.list", async (input) => {
    asked.push(input);
    if (input.threadId !== THREAD) return [];
    return input.types[0] === "thread/tokenUsage/updated"
      ? [{ data: { tokenUsage: { total: { totalTokens: 1_245_000, inputTokens: 1_200_000, cachedInputTokens: 900_000, outputTokens: 45_000 }, last: { totalTokens: 211_500 } } } }]
      : [{ data: { contextWindowUsage: { estimated: false, modelContextWindow: 1_000_000, usedTokens: 250_000 } } }];
  });
  const sample = (at) => ({
    at, thermal: 0, cpu: 30, load: 0.5, memory: null, procs: [], bb: null,
    threads: [{ threadId: THREAD, cpu: 12.4, processes: 3, memBytes: 2048 * MIB }],
  });
  const dir = mkdtempSync(join(tmpdir(), "pepel-usage-plugin-"));
  const sampled = [];
  await createHotspot(bb, {
    takeReading: async (at, options) => ({ live: sample(at), stored: options.store ? sample(at) : null }),
    usage: {
      dir,
      readProcesses: async () => [{ pid: 1161, argv: SERVER, cpuPercent: 62, rssBytes: 1428 * MIB, cpuMs: 3_600_000 }],
      readPlugins: async () => [{ id: "bb-account", name: "BB Account", status: "running", count: 3750, totalMs: 89_549_000, maxMs: 25_300, errorCount: 0 }],
      stacks: {
        async sample(pid) {
          sampled.push(pid);
          return {
            ok: true,
            sample: {
              at: 1, role: "server", pid, seconds: 10, path: join(dir, "stacks.txt"), busySamples: 304, waitingSamples: 5004,
              top: [{ symbol: "v8::base::FastDtoa", library: "node", count: 304, waiting: false }],
            },
          };
        },
      },
      ...over,
    },
  });
  return { harness, asked, dir, sampled };
}

test("nothing is collected until someone asks", async () => {
  const { harness, asked } = await load();
  assert.deepEqual(await harness.callRpc("usageLatest", null), { snapshot: null, stacks: [] });
  assert.deepEqual(asked, []);
});

test("usageCollect returns the snapshot and usageLatest repeats it without reading again", async () => {
  const { harness, asked } = await load();
  const { snapshot } = await harness.callRpc("usageCollect", null);
  assert.deepEqual(snapshot.processes, [{ role: "server", count: 1, cpuPercent: 62, rssBytes: 1428 * MIB, cpuMs: 3_600_000, topPid: 1161 }]);
  assert.deepEqual(snapshot.plugins.map((row) => [row.id, row.count, row.delta]), [["bb-account", 3750, null]]);
  assert.deepEqual(snapshot.threads, [{
    threadId: THREAD, title: "Busy build", cpu: 12.4, memBytes: 2048 * MIB,
    tokens: { totalTokens: 1_245_000, inputTokens: 1_200_000, cachedInputTokens: 900_000, outputTokens: 45_000, lastCallTokens: 211_500 },
    context: { usedTokens: 250_000, windowTokens: 1_000_000, percent: 25, compactAtTokens: null, estimated: false },
  }]);
  // One newest event of each kind, for the one thread active in the last day.
  assert.deepEqual(asked, [
    { threadId: THREAD, types: ["thread/tokenUsage/updated"], order: "desc", limit: "1" },
    { threadId: THREAD, types: ["thread/contextWindowUsage/updated"], order: "desc", limit: "1" },
  ]);
  assert.deepEqual((await harness.callRpc("usageLatest", null)).snapshot, snapshot);
  assert.equal(asked.length, 2);
});

test("usageSample takes a pid and keeps what the sampler returned", async () => {
  const { harness, sampled } = await load();
  const result = await harness.callRpc("usageSample", { pid: 1161 });
  assert.equal(result.ok, true);
  assert.deepEqual(sampled, [1161]);
  assert.deepEqual((await harness.callRpc("usageLatest", null)).stacks.map((stack) => [stack.role, stack.pid]), [["server", 1161]]);
  await assert.rejects(harness.callRpc("usageSample", { pid: "1161; rm -rf /" }));
  await assert.rejects(harness.callRpc("usageSample", { pid: 0 }));
  assert.deepEqual(sampled, [1161]);
});

test("usageExport writes the anonymous files and says where", async () => {
  const { harness, dir } = await load();
  const files = await harness.callRpc("usageExport", { titles: false });
  assert.deepEqual(readdirSync(dir).length, 2);
  assert.equal(files.markdown.startsWith(dir), true);
  const markdown = readFileSync(files.markdown, "utf8");
  assert.equal(markdown.includes(`| ${THREAD} | 12.4 | 2.00 GB | 1.25M | 900K | 45K | 212K | 25 % of 1M |`), true);
  assert.equal(markdown.includes("Busy build"), false);
});

test("the agent tool reads the summary and can neither sample stacks nor export", async () => {
  const { harness, sampled, dir } = await load();
  const names = harness.registrations.agentTools.map((tool) => tool.name);
  assert.deepEqual(names.filter((name) => /usage|sample|export/.test(name)), ["pepel_usage"]);
  const tool = harness.registrations.agentTools.find((entry) => entry.name === "pepel_usage");
  assert.deepEqual(tool.parse({}), { ok: true, value: { refresh: false } });

  const text = await run(tool, {});
  assert.equal(text.includes("| Server | 1 | 62 | 1.39 GB | 1 h 00 min |"), true);
  assert.equal(text.includes("| bb-account | 3750 | 24 h 52 min | 23.9 s | 25.3 s | 0 | – |"), true);
  assert.equal(text.includes(`| Busy build (${THREAD}) | 12.4 |`), true);
  assert.deepEqual(sampled, []);
  assert.deepEqual(readdirSync(dir), []);
});

test("the agent tool answers from the last snapshot; a refresh is taken at most once a minute", async () => {
  let calls = 0;
  let now = Date.UTC(2026, 11, 17, 19, 30);
  const { harness } = await load({ readProcesses: async () => { calls += 1; return []; }, now: () => now });
  const tool = harness.registrations.agentTools.find((entry) => entry.name === "pepel_usage");
  await run(tool, {});
  await run(tool, {});
  assert.equal(calls, 1);
  // An agent asking again right away must not move the baseline the page compares with.
  now += 59_000;
  await run(tool, { refresh: true });
  assert.equal(calls, 1);
  now += 2_000;
  await run(tool, { refresh: true });
  assert.equal(calls, 2);
});

test("the sampler's own timer never collects usage", async () => {
  let reads = 0;
  const { harness, asked } = await load({ readProcesses: async () => { reads += 1; return []; }, readPlugins: async () => { reads += 1; return null; } });
  const service = harness.runService("sampler");
  await new Promise((resolve) => setTimeout(resolve, 60));
  service.controller.abort();
  await service.done;
  await harness.runSchedule?.("prune");
  assert.equal(reads, 0);
  assert.deepEqual(asked, []);
  assert.deepEqual(await harness.callRpc("usageLatest", null), { snapshot: null, stacks: [] });
});

test("bb makosh-pepel usage prints the summary; --export writes the files", async () => {
  const { harness, dir } = await load();
  const cli = await harness.runCli(["usage"]);
  assert.equal(cli.exitCode, 0);
  assert.equal(cli.stdout.includes("## BB processes"), true);
  assert.equal(cli.stdout.includes(`| Busy build (${THREAD}) | 12.4 |`), true);
  assert.deepEqual(readdirSync(dir), []);

  const exported = await harness.runCli(["usage", "--export"]);
  assert.equal(exported.exitCode, 0);
  const [json, markdown] = readdirSync(dir).sort();
  assert.equal(exported.stdout, `Wrote ${join(dir, markdown)}\nWrote ${join(dir, json)}\nThread titles are left out. Add --titles to include them.`);

  const parsed = JSON.parse((await harness.runCli(["usage", "--json"])).stdout);
  assert.deepEqual(parsed.snapshot.processes.map((row) => row.role), ["server"]);
});

test("without a runner the summary still shows threads and says what it could not read", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-pepel" });
  await createHotspot(bb, { takeReading: async (at) => ({ live: { at, thermal: 0, cpu: 1, load: 0.1, memory: null, threads: [], procs: [], bb: null }, stored: null }) });
  const { snapshot } = await harness.callRpc("usageCollect", null);
  assert.deepEqual([snapshot.processes, snapshot.plugins, snapshot.threads], [[], null, []]);
  assert.deepEqual(await harness.callRpc("usageSample", { pid: 1161 }), { ok: false, error: "Stack samples are not available here." });
});
