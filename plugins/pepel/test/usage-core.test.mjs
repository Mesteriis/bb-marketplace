/** The usage summary's rules: BB process roles, plugin deltas, token events, `sample` reports, the text. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bbRole, roleUsage } from "../src/core/usage-processes.ts";
import { parsePluginList, pluginRows } from "../src/core/usage-plugins.ts";
import { readContextEvent, readTokenEvent } from "../src/core/usage-tokens.ts";
import { parseSampleReport } from "../src/core/usage-stacks.ts";
import { bytesText, durationText, usageMarkdown, withoutTitles } from "../src/core/usage-text.ts";

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

// Command lines as `ps` printed them on 2026-12-17, user directories shortened.
const APP = "/Applications/dev/bb.app/Contents";
const NODE_FLAGS = `${APP}/MacOS/bb --use-system-ca --use-env-proxy ${APP}/Resources/app.asar.unpacked/node_modules/bb-app`;
const ARGV = {
  main: `${APP}/MacOS/bb`,
  gpu: `${APP}/Frameworks/bb Helper.app/Contents/MacOS/bb Helper --type=gpu-process --gpu-recent-crash-count=0 --user-data-dir=/Users/u/Library/Application Support/bb`,
  network: `${APP}/Frameworks/bb Helper.app/Contents/MacOS/bb Helper --type=utility --utility-sub-type=network.mojom.NetworkService --lang=ru`,
  window: `${APP}/Frameworks/bb Helper (Renderer).app/Contents/MacOS/bb Helper (Renderer) --type=renderer --user-data-dir=/Users/u/Library/Application Support/bb`,
  bridge: `${APP}/MacOS/bb ${APP}/Resources/app.asar.unpacked/dist/bb-app-bridge.mjs`,
  server: `${NODE_FLAGS}/server/dist/index.js`,
  daemon: `${NODE_FLAGS}/host-daemon/dist/daemon-bundle.mjs`,
  watcher: `${NODE_FLAGS}/host-daemon/dist/bb-parcel-watcher-child.mjs`,
  pluginWorker: `${NODE_FLAGS}/host-daemon/dist/bb-plugin-host-worker.mjs /Users/u/.bb/plugins/x`,
  providerWorker: `${NODE_FLAGS}/host-daemon/dist/bb-provider-bridge-worker.mjs /Users/u/.bb/y`,
  cli: `/Users/u/.local/share/mise/installs/node/24/bin/node ${APP}/Resources/app.asar.unpacked/node_modules/bb-app/host-daemon/dist/bb concurrency-limit status --json`,
  wrapper: `${APP}/MacOS/bb -e \nconst { spawn } = require('node:child_process');`,
};

test("each BB process gets its role from its command line", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(ARGV).map(([key, argv]) => [key, bbRole(argv)])),
    {
      main: "main", gpu: "gpu", network: "utility", window: "window", bridge: "bridge", server: "server",
      daemon: "daemon", watcher: "watcher", pluginWorker: "plugin-worker", providerWorker: "provider-worker",
      cli: null, wrapper: "other",
    },
  );
});

test("only a process whose own executable is the BB app counts as BB's", () => {
  // The app's path as an argument of some other program is not the app.
  assert.equal(bbRole(`/usr/bin/less ${APP}/MacOS/bb`), null);
  assert.equal(bbRole(`/usr/bin/less ${APP}/Resources/x --type=renderer`), null);
  assert.equal(bbRole(`/opt/homebrew/bin/node ${APP}/Resources/app.asar.unpacked/node_modules/bb-app/server/dist/index.js`), null);
  assert.equal(bbRole(`node /tmp/bb.app/Contents/MacOS/bb`), null);
  // A script outside the app run by the app's runtime is not one of its roles.
  assert.equal(bbRole(`${APP}/MacOS/bb --use-system-ca /tmp/evil/server/dist/index.js`), "other");
  // The app installed under a directory with a space in its name is still the app.
  assert.equal(bbRole("/Users/u/My Apps/bb.app/Contents/MacOS/bb"), "main");
  assert.equal(bbRole("/Users/u/My Apps/bb.app/Contents/MacOS/bb --inspect"), "main");
});

test("a process outside the app is not BB's", () => {
  assert.equal(bbRole("/Users/u/.cache/puppeteer/chrome/Google Chrome for Testing --headless=new"), null);
  assert.equal(bbRole("/opt/homebrew/bin/node server/dist/index.js"), null);
});

test("roles sum their processes, busiest first, and name the busiest pid", () => {
  const row = (pid, argv, cpuPercent, mib, cpuMs = null) => ({ pid, argv, cpuPercent, rssBytes: mib * 1_048_576, cpuMs });
  const usage = roleUsage([
    row(734, ARGV.main, 7.2, 194, 60_000),
    row(1161, ARGV.server, 62, 1428, 3_600_000),
    row(3291, ARGV.window, 102.5, 816, 7_200_000),
    row(3293, ARGV.pluginWorker, 0.5, 49),
    row(3294, ARGV.pluginWorker, 2.5, 57, 1_000),
    row(99, "/usr/bin/ssh host", 50, 10, 5),
  ]);
  assert.deepEqual(usage, [
    { role: "window", count: 1, cpuPercent: 102.5, rssBytes: 816 * 1_048_576, cpuMs: 7_200_000, topPid: 3291 },
    { role: "server", count: 1, cpuPercent: 62, rssBytes: 1428 * 1_048_576, cpuMs: 3_600_000, topPid: 1161 },
    { role: "main", count: 1, cpuPercent: 7.2, rssBytes: 194 * 1_048_576, cpuMs: 60_000, topPid: 734 },
    { role: "plugin-worker", count: 2, cpuPercent: 3, rssBytes: 106 * 1_048_576, cpuMs: 1_000, topPid: 3294 },
  ]);
});

test("the plugin list keeps each plugin's handler counters", () => {
  const plugins = parsePluginList(JSON.parse(fixture("plugin-list.json")));
  assert.deepEqual(plugins, [
    { id: "account-pool", name: "Account Pooler [Experimental]", status: "running", count: 38041, totalMs: 20804861.075407974, maxMs: 176780.29812499997, errorCount: 0 },
    { id: "makosh-pepel", name: "Makosh Pepel", status: "running", count: 741, totalMs: 43654.82616691291, maxMs: 10475.06387500465, errorCount: 1 },
    { id: "quality-guard", name: "Quality Guard", status: "running", count: 1085, totalMs: 413611.97516517056, maxMs: 5026.20679199975, errorCount: 175 },
    { id: "account-pool-balanced", name: "OXI Account Pool", status: "disabled", count: 0, totalMs: 0, maxMs: 0, errorCount: 0 },
  ]);
});

test("something that is not a plugin list reads as unknown", () => {
  assert.equal(parsePluginList({ ok: false }), null);
  assert.equal(parsePluginList("text"), null);
});

const plugin = (id, count, totalMs, errorCount = 0, maxMs = 10) => ({ id, name: id, status: "running", count, totalMs, maxMs, errorCount });

test("plugin rows show the growth since the previous snapshot, most time first", () => {
  const rows = pluginRows(
    [plugin("a", 110, 5_000, 3), plugin("b", 20, 90_000), plugin("c", 7, 100), plugin("idle", 0, 0)],
    [plugin("a", 100, 2_000, 1), plugin("b", 20, 90_000)],
  );
  assert.deepEqual(rows.map((row) => [row.id, row.delta]), [
    ["b", { count: 0, totalMs: 0, errorCount: 0 }],
    ["a", { count: 10, totalMs: 3_000, errorCount: 2 }],
    ["c", null],
  ]);
  assert.equal(rows[1].averageMs, 5_000 / 110);
});

test("counters that went down mean the plugin restarted: no growth is claimed", () => {
  const rows = pluginRows([plugin("a", 5, 300)], [plugin("a", 100, 2_000)]);
  assert.deepEqual(rows.map((row) => row.delta), [null]);
});

test("without a previous snapshot there is no growth", () => {
  assert.deepEqual(pluginRows([plugin("a", 5, 300)], null).map((row) => row.delta), [null]);
});

test("a token event gives the thread's totals and its last turn", () => {
  const part = (inputTokens, cachedInputTokens, outputTokens, totalTokens) => ({ inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens: 0, totalTokens });
  const usage = readTokenEvent({
    type: "thread/tokenUsage/updated", threadId: "thr_abc12345", providerThreadId: "p",
    tokenUsage: { total: part(1_200_000, 900_000, 45_000, 1_245_000), last: part(210_000, 200_000, 1_500, 211_500), modelContextWindow: 1_000_000 },
  });
  assert.deepEqual(usage, { totalTokens: 1_245_000, inputTokens: 1_200_000, cachedInputTokens: 900_000, outputTokens: 45_000, lastTurnTokens: 211_500 });
  assert.equal(readTokenEvent({ tokenUsage: { total: { totalTokens: "many" } } }), null);
  assert.equal(readTokenEvent(undefined), null);
});

test("a context event gives how full the window is and where it compacts", () => {
  const context = readContextEvent({
    contextWindowUsage: {
      estimated: false, modelContextWindow: 1_000_000, usedTokens: 250_000,
      snapshot: { autoCompactAtTokens: 800_000, usedTokens: 250_000, contextWindowTokens: 1_000_000, categories: [] },
    },
  });
  assert.deepEqual(context, { usedTokens: 250_000, windowTokens: 1_000_000, percent: 25, compactAtTokens: 800_000, estimated: false });
});

test("a context event without a window or a count gives no percent", () => {
  assert.deepEqual(readContextEvent({ contextWindowUsage: { estimated: true, modelContextWindow: null, usedTokens: 40_000 } }), {
    usedTokens: 40_000, windowTokens: null, percent: null, compactAtTokens: null, estimated: true,
  });
  assert.deepEqual(readContextEvent({ contextWindowUsage: { estimated: true, modelContextWindow: 200_000, usedTokens: null } }), {
    usedTokens: null, windowTokens: 200_000, percent: null, compactAtTokens: null, estimated: true,
  });
  assert.equal(readContextEvent({}), null);
});

test("a sample report lists the top of the stack, with waiting told apart", () => {
  const report = parseSampleReport(fixture("sample-node.txt"), 5);
  assert.equal(report.process, "node");
  assert.equal(report.pid, 85497);
  assert.deepEqual(report.top, [
    { symbol: "__psynch_cvwait", library: "libsystem_kernel.dylib", count: 5004, waiting: true },
    { symbol: "kevent", library: "libsystem_kernel.dylib", count: 1251, waiting: true },
    { symbol: "semaphore_wait_trap", library: "libsystem_kernel.dylib", count: 1251, waiting: true },
    { symbol: "v8::base::FastDtoa(double, v8::base::FastDtoaMode, int, v8::base::Vector<char>, int*, int*)", library: "node", count: 304, waiting: false },
    {
      symbol: "v8::internal::JsonStringifier::Serialize_<false>(v8::internal::Handle<v8::internal::Union<v8::internal::Smi, v8::internal::HeapNumber, v8::internal::BigInt, v8:…",
      library: "node", count: 84, waiting: false,
    },
  ]);
  // Every listed row counts, not only the five returned: 13 rows in the fixture.
  assert.equal(report.waitingSamples, 7506);
  assert.equal(report.busySamples, 304 + 84 + 81 + 74 + 69 + 57 + 37 + 32 + 30 + 25);
});

test("a row in another shape is read or skipped, never the end of the table", () => {
  const report = parseSampleReport([
    "Sort by top of stack, same collapsed (when >= 5):",
    "        ???  (in <unknown binary>)  [0x10a2b3c4d]        40",
    "        something sample printed in a shape nobody expected",
    "        uv__io_poll  (in node)        25",
    "        kevent  (in libsystem_kernel.dylib)        9",
    "",
    "Binary Images:",
  ].join("\n"));
  assert.deepEqual(report.top, [
    { symbol: "???", library: "<unknown binary>", count: 40, waiting: false },
    { symbol: "uv__io_poll", library: "node", count: 25, waiting: false },
    { symbol: "kevent", library: "libsystem_kernel.dylib", count: 9, waiting: true },
  ]);
  assert.deepEqual([report.busySamples, report.waitingSamples], [65, 9]);
});

test("text that is not a sample report gives nothing", () => {
  assert.equal(parseSampleReport("sample: cannot find process 1"), null);
  assert.equal(parseSampleReport(""), null);
});

const SNAPSHOT = {
  at: Date.UTC(2026, 11, 17, 19, 30),
  processes: [
    { role: "window", count: 1, cpuPercent: 102.5, rssBytes: 816 * 1_048_576, cpuMs: 7_200_000, topPid: 3291 },
    { role: "plugin-worker", count: 13, cpuPercent: 0.4, rssBytes: 512 * 1_048_576, cpuMs: null, topPid: 3294 },
  ],
  plugins: [
    { id: "bb-account", name: "BB Account", status: "running", count: 3750, totalMs: 89_549_000, maxMs: 25_300, errorCount: 0, averageMs: 23_879.7, delta: { count: 12, totalMs: 61_000, errorCount: 0 } },
    { id: "quality-guard", name: "Quality Guard", status: "running", count: 1085, totalMs: 413_612, maxMs: 5_026, errorCount: 175, averageMs: 381.2, delta: null },
  ],
  threads: [
    {
      threadId: "thr_abc12345", title: "pepel: usage", cpu: 12.4, memBytes: 2_147_483_648,
      tokens: { totalTokens: 1_245_000, inputTokens: 1_200_000, cachedInputTokens: 900_000, outputTokens: 45_000, lastTurnTokens: 211_500 },
      context: { usedTokens: 250_000, windowTokens: 1_000_000, percent: 25, compactAtTokens: 800_000, estimated: false },
    },
    { threadId: "thr_zzz99999", title: null, cpu: null, memBytes: null, tokens: null, context: null },
  ],
  notes: ["Tokens are read for the 40 most recently active threads."],
};

test("the summary reads as Markdown tables", () => {
  assert.deepEqual(usageMarkdown(SNAPSHOT, { timeZone: "UTC" }), [
    "# Makosh Pepel usage, 2026-12-17 19:30",
    "",
    "## BB processes",
    "",
    "| Role | Processes | CPU, % of one core | Memory | CPU time |",
    "| --- | ---: | ---: | ---: | ---: |",
    "| Window (renderer) | 1 | 102.5 | 816 MB | 2 h 00 min |",
    "| Plugin workers | 13 | 0.4 | 512 MB | – |",
    "",
    "## Plugins",
    "",
    "Handler time is how long callers waited, not processor time; a plugin that waits on the network reads high.",
    "",
    "| Plugin | Calls | Time | Average | Longest | Errors | Since previous snapshot |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    "| bb-account | 3750 | 24 h 52 min | 23.9 s | 25.3 s | 0 | +12 calls, +1 min 01 s |",
    "| quality-guard | 1085 | 6 min 54 s | 381 ms | 5.0 s | 175 | – |",
    "",
    "## Threads",
    "",
    "| Thread | CPU, % of the machine | Memory | Tokens | Cached input | Output | Last turn | Context |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    "| pepel: usage (thr_abc12345) | 12.4 | 2.00 GB | 1.25M | 900K | 45K | 212K | 25 % of 1M, compacts at 800K |",
    "| thr_zzz99999 | – | – | – | – | – | – | – |",
    "",
    "Tokens are read for the 40 most recently active threads.",
  ]);
});

test("the copy for BB's developers names threads by id only", () => {
  const lines = usageMarkdown(withoutTitles(SNAPSHOT), { timeZone: "UTC" });
  assert.equal(lines[22], "| thr_abc12345 | 12.4 | 2.00 GB | 1.25M | 900K | 45K | 212K | 25 % of 1M, compacts at 800K |");
  assert.equal(lines.join("\n").includes("pepel: usage"), false);
});

test("a summary whose plugin list could not be read says so", () => {
  const lines = usageMarkdown({ ...SNAPSHOT, plugins: null, threads: [], notes: [] }, { timeZone: "UTC" });
  assert.deepEqual(lines.slice(9), ["## Plugins", "", "BB's plugin list could not be read.", "", "## Threads", "", "No thread has been active in the last day."]);
});

test("durations and sizes do not print a unit's full count", () => {
  assert.deepEqual([59_940, 59_950, 60_000, 3_599_400, 3_599_600].map(durationText), ["59.9 s", "1 min 00 s", "1 min 00 s", "59 min 59 s", "1 h 00 min"]);
  assert.deepEqual([999.4, 999.6].map(durationText), ["999 ms", "1.0 s"]);
  assert.deepEqual([1023.4 * 1_048_576, 1023.6 * 1_048_576].map(bytesText), ["1023 MB", "1.00 GB"]);
});
