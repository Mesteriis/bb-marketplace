import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { LIMIT_MIGRATIONS, createLimitStore } from "../src/adapters/bb/limit-store.ts";
import { LimitRefused, createLimiter } from "../src/adapters/bb/limiter.ts";

const HOST = "host_qu7wvy3gxm";
const MINUTE = 60_000;
const START = 1_800_000_000_000;

/** A sample with every reading normal and all CPU use coming from BB. */
const sample = (over = {}) => ({ load: 1.0, cpu: 50, thermal: 0, memory: { pressure: "normal" }, bb: { cpu: 50 }, ...over });

/**
 * A limiter over an in-memory database and a fake `bb`: `host.override` is
 * what BB holds, `sets` every write, and each sample advances the clock a minute.
 */
function setup({ override = 6, automatic = 18, settings = {}, load5 = 1.0 } = {}) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  for (const sql of LIMIT_MIGRATIONS) db.exec(sql);
  const store = createLimitStore(db);
  const host = { override, automatic, readable: true, writable: true };
  const sets = [];
  const log = { warn: [], info: [], changed: [], stuck: 0 };
  const config = { autoLimit: true, limitMin: 2, limitMax: 12, foreignSharePercent: 30, ...settings };
  const clock = { now: START, load5 };
  const limiter = createLimiter({
    cli: {
      read: async () =>
        host.readable
          ? { hostId: HOST, override: host.override, effective: host.override ?? host.automatic, automatic: host.automatic }
          : null,
      set: async (hostId, limit) => {
        sets.push([hostId, limit]);
        if (host.writable || host.lateApply) host.override = limit;
        return host.writable;
      },
    },
    store,
    settings: async () => config,
    load5: () => clock.load5,
    now: () => clock.now,
    warn: (message) => log.warn.push(message),
    info: (message) => log.info.push(message),
    onChanged: (change) => log.changed.push(change),
    onStuck: () => void (log.stuck += 1),
  });
  const feed = async (over) => {
    clock.now += MINUTE;
    await limiter.onSample(sample(over));
  };
  const journal = () => store.changes(0, Number.MAX_SAFE_INTEGER, 50);
  return { limiter, store, host, sets, log, config, clock, feed, journal };
}

test("an overloaded sample lowers the host limit and journals why, with the sample's numbers", async () => {
  const { feed, sets, journal, host, log } = setup();
  await feed({ load: 2.5, cpu: 80, bb: { cpu: 60 }, thermal: 1 });
  assert.deepEqual(sets, [[HOST, 4]]);
  assert.equal(host.override, 4);
  assert.deepEqual(journal(), [
    { at: START + MINUTE, from: 6, to: 4, source: "rule", cause: "load", load1: 2.5, load5: 1.0, pressure: "normal", thermal: 1, bbShare: 0.75 },
  ]);
  assert.equal(log.changed.length, 1);
});

test("a steady sample writes nothing", async () => {
  const { feed, sets, journal } = setup();
  await feed();
  assert.deepEqual([sets, journal()], [[], []]);
});

test("with the automatic limit off the rule never writes", async () => {
  const { feed, sets, journal } = setup({ settings: { autoLimit: false } });
  await feed({ load: 3 });
  await feed({ memory: { pressure: "critical" } });
  assert.deepEqual([sets, journal()], [[], []]);
});

test("a host that follows its automatic limit is brought inside the bounds first", async () => {
  const { feed, sets, journal } = setup({ override: null });
  await feed();
  assert.deepEqual(sets, [[HOST, 12]]);
  assert.deepEqual([journal()[0].from, journal()[0].to, journal()[0].cause], [18, 12, "clamp"]);
});

test("a change made outside the plugin is journalled and becomes the new starting point", async () => {
  const { feed, sets, journal, host } = setup();
  await feed();
  host.override = 9;
  await feed({ load: 1.6 });
  assert.deepEqual(sets, [[HOST, 8]]);
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source, row.cause]), [
    [9, 8, "rule", "load"],
    [6, 9, "manual", null],
  ]);
});

test("when bb cannot be read nothing changes and the warning is logged once", async () => {
  const { feed, sets, journal, host, log, limiter } = setup();
  host.readable = false;
  await feed({ load: 3 });
  await feed({ load: 3 });
  assert.deepEqual([sets, journal(), log.warn.length], [[], [], 1]);
  const status = await limiter.status();
  assert.deepEqual([status.available, status.limit, status.hostId], [false, null, null]);
});

test("a limit bb refuses is not journalled and is tried again on the next sample", async () => {
  const { feed, sets, journal, host } = setup();
  host.writable = false;
  await feed({ load: 2.5 });
  assert.deepEqual([sets, journal()], [[[HOST, 4]], []]);
  host.writable = true;
  await feed({ load: 2.5 });
  assert.deepEqual(sets, [[HOST, 4], [HOST, 4]]);
  assert.equal(journal().length, 1);
});

test("a hold pins the limit until it runs out, then the rule resumes", async () => {
  const { limiter, feed, sets, journal, clock } = setup();
  const held = await limiter.hold(10, 2);
  assert.deepEqual([held.limit, held.hold], [10, { limit: 10, until: START + 2 * 60 * MINUTE }]);
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source]), [[6, 10, "hold"]]);
  await feed({ load: 3 });
  assert.deepEqual(sets, [[HOST, 10]], "held: the overloaded sample changed nothing");
  clock.now = START + 2 * 60 * MINUTE;
  await feed({ load: 3 });
  assert.deepEqual(sets.at(-1), [HOST, 8]);
  assert.equal((await limiter.status()).hold, null);
});

test("a hold that ran out while the plugin was off is dropped at the first sample", async () => {
  const { limiter, feed, sets, clock } = setup();
  await limiter.hold(6, 1);
  clock.now = START + 5 * 60 * MINUTE;
  await feed({ load: 2.5 });
  assert.deepEqual(sets, [[HOST, 4]]);
});

test("release ends a hold at once", async () => {
  const { limiter, feed, sets } = setup();
  await limiter.hold(6, 8);
  assert.equal((await limiter.release()).hold, null);
  await feed({ load: 2.5 });
  assert.deepEqual(sets, [[HOST, 4]]);
});

test("a hold above the host's automatic limit, below zero, fractional or of another length is refused", async () => {
  const { limiter, sets } = setup();
  for (const [limit, hours] of [[19, 2], [-1, 2], [2.5, 2], [6, 3], [6, 0]]) {
    await assert.rejects(limiter.hold(limit, hours), LimitRefused);
  }
  assert.deepEqual(sets, []);
  assert.equal((await limiter.hold(18, 1)).limit, 18);
  assert.equal((await limiter.hold(0, 1)).limit, 0);
});

test("load that BB did not cause leaves the limit alone", async () => {
  const { feed, sets } = setup();
  await feed({ load: 2.5, cpu: 90, bb: { cpu: 20 } });
  assert.deepEqual(sets, []);
  await feed({ load: 2.5, cpu: 90, bb: null });
  assert.deepEqual(sets, [[HOST, 4]], "unknown share: not treated as foreign");
});

test("a sample without a memory reading neither lowers nor blocks a raise", async () => {
  const { feed, sets } = setup({ load5: 0.5 });
  for (let i = 0; i < 5; i += 1) await feed({ load: 0.5, memory: null });
  assert.deepEqual(sets, [[HOST, 7]]);
});

test("stuck at the minimum raises one signal, and no second one within half an hour", async () => {
  const { feed, log, sets } = setup({ override: 2 });
  for (let i = 0; i < 3; i += 1) await feed({ load: 3 });
  assert.equal(log.stuck, 1);
  await feed({ load: 1.0 });
  for (let i = 0; i < 3; i += 1) await feed({ load: 3 });
  assert.equal(log.stuck, 1, "seven minutes later: too soon");
  for (let i = 0; i < 30; i += 1) await feed({ load: 1.0 });
  for (let i = 0; i < 3; i += 1) await feed({ load: 3 });
  assert.equal(log.stuck, 2);
  assert.deepEqual(sets, []);
});

test("status reports the limit, the bounds, the automatic limit and the newest change", async () => {
  const { limiter, feed } = setup();
  await feed({ load: 1.7 });
  const status = await limiter.status();
  assert.deepEqual(
    { ...status, last: [status.last.from, status.last.to, status.last.cause] },
    { available: true, hostId: HOST, limit: 5, automatic: 18, auto: true, hold: null, min: 2, max: 12, last: [6, 5, "load"] },
  );
});

test("the journal prunes by time and skips rows it cannot read", async () => {
  const { store, feed } = setup();
  await feed({ load: 2.5 });
  store.add({ at: START - 10, from: 3, to: 4, source: "rule", cause: "calm", load1: 0.1, load5: 0.1, pressure: null, thermal: null, bbShare: null });
  assert.equal(store.changes(0, Number.MAX_SAFE_INTEGER, 50).length, 2);
  assert.equal(store.prune(START), 1);
  assert.deepEqual(store.changes(0, Number.MAX_SAFE_INTEGER, 50).map((row) => row.to), [4]);
});

test("a write bb reported as failed but applied is the rule's change, not an outside one", async () => {
  const { feed, journal, host, sets } = setup();
  // `bb` timed out after BB had already taken the value.
  host.writable = false;
  host.lateApply = true;
  await feed({ load: 2.5 });
  host.writable = true;
  await feed({ load: 2.5 });
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source]), [[6, 4, "rule"]]);
  assert.deepEqual(sets, [[HOST, 4]], "the pause after a lowering still holds on the next sample");
});
