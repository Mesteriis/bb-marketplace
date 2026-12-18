import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { INITIAL_LIMITER_STATE, LIMIT_MIGRATIONS, createLimitStore } from "../src/adapters/bb/limit-store.ts";
import { LimitRefused, createLimiter } from "../src/adapters/bb/limiter.ts";

const HOST = "host_abcd1234";
const MINUTE = 60_000;
const START = 1_800_000_000_000;

/** A sample with every reading normal and all CPU use coming from BB. */
const sample = (over = {}) => ({ load: 1.0, cpu: 50, thermal: 0, memory: { pressure: "normal" }, bb: { cpu: 50 }, ...over });

/**
 * A limiter over an in-memory database and a fake `bb`. `host.override` is the
 * host's built-in limit, `sets` and `autos` every write to it. With `limit`
 * the subthread limit is already stored (migrated); with `limit: null` the
 * state is empty and the first sample migrates. Each sample advances the
 * clock a minute.
 */
function setup({ limit = 6, override = null, automatic = 18, settings = {}, load5 = 1.0 } = {}) {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  for (const sql of LIMIT_MIGRATIONS) db.exec(sql);
  const store = createLimitStore(db);
  if (limit !== null) store.saveState({ ...INITIAL_LIMITER_STATE, limit, hostId: HOST, ceilingReleased: true });
  const host = { id: HOST, override, automatic, readable: true, autoAccepted: true };
  const sets = [];
  const autos = [];
  const log = { warn: [], info: [], changed: [], stuck: 0, raised: 0, cliCalls: 0 };
  const config = { autoLimit: true, limitMin: 2, limitMax: 12, foreignSharePercent: 30, ...settings };
  const clock = { now: START, load5 };
  const limiter = createLimiter({
    cli: {
      read: async () => {
        log.cliCalls += 1;
        return host.readable
          ? { hostId: host.id, override: host.override, effective: host.override ?? host.automatic, automatic: host.automatic }
          : null;
      },
      set: async (hostId, value) => {
        sets.push([hostId, value]);
        return true;
      },
      setAuto: async (hostId) => {
        autos.push(hostId);
        if (host.autoAccepted) host.override = null;
        return host.autoAccepted;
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
    onRaised: () => void (log.raised += 1),
  });
  const feed = async (over) => {
    clock.now += MINUTE;
    await limiter.onSample(sample(over));
  };
  const journal = () => store.changes(0, Number.MAX_SAFE_INTEGER, 50);
  return { limiter, store, host, sets, autos, log, config, clock, feed, journal };
}

test("an overloaded sample lowers the subthread limit, not the host's, and journals why", async () => {
  const { feed, sets, journal, limiter, log } = setup();
  await feed({ load: 2.5, cpu: 80, bb: { cpu: 60 }, thermal: 1 });
  assert.deepEqual(sets, []);
  assert.equal((await limiter.status()).limit, 4);
  assert.deepEqual(journal(), [
    { at: START + MINUTE, from: 6, to: 4, source: "rule", cause: "load", load1: 2.5, load5: 1.0, pressure: "normal", thermal: 1, bbShare: 0.75 },
  ]);
  assert.equal(log.changed.length, 1);
  assert.equal(log.raised, 0);
});

test("a steady sample changes nothing", async () => {
  const { feed, sets, journal, limiter } = setup();
  await feed();
  assert.deepEqual([sets, journal(), (await limiter.status()).limit], [[], [], 6]);
});

test("with the automatic limit off the rule never moves the limit", async () => {
  const { feed, sets, journal, limiter } = setup({ settings: { autoLimit: false } });
  await feed({ load: 3 });
  await feed({ memory: { pressure: "critical" } });
  assert.deepEqual([sets, journal(), (await limiter.status()).limit], [[], [], 6]);
});

test("a stored limit above the bounds is brought inside them first", async () => {
  const { feed, sets, journal } = setup({ limit: 18 });
  await feed();
  assert.deepEqual(sets, []);
  assert.deepEqual([journal()[0].from, journal()[0].to, journal()[0].cause], [18, 12, "clamp"]);
});

test("first sample with an override on the host: the override becomes the limit, the host goes back to auto", async () => {
  const { feed, sets, autos, journal, limiter, host } = setup({ limit: null, override: 11 });
  await feed();
  const status = await limiter.status();
  assert.deepEqual([status.available, status.limit, status.ceiling, status.hostId], [true, 11, 18, HOST]);
  assert.deepEqual(autos, [HOST]);
  assert.deepEqual(sets, []);
  assert.equal(host.override, null);
  assert.deepEqual(journal(), [
    { at: START + MINUTE, from: 11, to: 11, source: "migrate", cause: null, load1: null, load5: null, pressure: null, thermal: null, bbShare: null },
  ]);
});

test("first sample without an override: the smaller of the host ceiling and the maximum, host untouched", async () => {
  const { feed, autos, sets, journal, limiter } = setup({ limit: null, override: null });
  await feed();
  assert.equal((await limiter.status()).limit, 12);
  assert.deepEqual([autos, sets], [[], []]);
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source]), [[18, 12, "migrate"]]);
});

test("when bb refuses auto the limit is kept, auto is tried again, and the journal gets one migrate row", async () => {
  const { feed, autos, journal, limiter, host } = setup({ limit: null, override: 11 });
  host.autoAccepted = false;
  await feed();
  assert.equal((await limiter.status()).limit, 11);
  assert.equal(autos.length, 1);
  await feed();
  assert.equal(autos.length, 2);
  host.autoAccepted = true;
  await feed();
  assert.equal(autos.length, 3);
  await feed();
  assert.equal(autos.length, 3, "released: no more tries");
  assert.deepEqual(journal().map((row) => row.source), ["migrate"]);
});

test("a number someone else puts into the host limit later is left alone and shown as the ceiling", async () => {
  const { feed, autos, sets, limiter } = setup({ limit: 6, override: 7 });
  await feed();
  assert.deepEqual([autos, sets], [[], []]);
  const status = await limiter.status();
  assert.deepEqual([status.limit, status.ceiling], [6, 7]);
});

test("the rule does not raise the limit above the host's ceiling", async () => {
  const { feed, limiter, log } = setup({ limit: 8, override: 8, load5: 0.5 });
  for (let i = 0; i < 5; i += 1) await feed({ load: 0.5 });
  assert.equal((await limiter.status()).limit, 8);
  assert.equal(log.raised, 0);
});

test("a calm run raises the limit and asks for a recheck", async () => {
  const { feed, limiter, log, sets } = setup({ load5: 0.5 });
  for (let i = 0; i < 5; i += 1) await feed({ load: 0.5, memory: null });
  assert.equal((await limiter.status()).limit, 7);
  assert.deepEqual(sets, []);
  assert.equal(log.raised, 1);
});

test("when bb cannot be read after the move the limit still shows, the ceiling does not, and the rule waits", async () => {
  const { feed, journal, host, log, limiter } = setup();
  host.readable = false;
  await feed({ load: 3 });
  await feed({ load: 3 });
  assert.deepEqual([journal(), log.warn.length], [[], 1]);
  const status = await limiter.status();
  assert.deepEqual([status.available, status.limit, status.ceiling, status.hostId], [true, 6, null, HOST]);
});

test("before the move an unreadable host leaves the limit unknown", async () => {
  const { feed, host, limiter } = setup({ limit: null, override: 11 });
  host.readable = false;
  await feed();
  const status = await limiter.status();
  assert.deepEqual([status.available, status.limit, status.hostId], [false, null, null]);
});

test("current answers from memory, without asking bb", async () => {
  const { feed, limiter, log } = setup({ limit: null, override: 11 });
  assert.deepEqual(limiter.current(), { limit: null, hostId: null });
  await feed();
  const calls = log.cliCalls;
  assert.deepEqual(limiter.current(), { limit: 11, hostId: HOST });
  assert.equal(log.cliCalls, calls);
});

test("a limit stored by an earlier run is known before the first sample", () => {
  const { limiter, log } = setup({ limit: 9 });
  assert.deepEqual(limiter.current(), { limit: 9, hostId: HOST });
  assert.equal(log.cliCalls, 0);
});

test("the limit follows the host that is read: a new host id is stored, nothing is migrated or written again", async () => {
  const { feed, limiter, autos, sets, journal, host, log } = setup({ limit: null, override: 11 });
  await feed();
  assert.equal(autos.length, 1);
  host.id = "host_wxyz5678";
  host.override = null;
  await feed();
  assert.deepEqual(limiter.current(), { limit: 11, hostId: "host_wxyz5678" });
  assert.equal(log.raised, 1);
  assert.equal((await limiter.status()).hostId, "host_wxyz5678");
  assert.deepEqual([autos.length, sets], [1, []]);
  assert.deepEqual(journal().filter((row) => row.source === "migrate").length, 1);
  assert.equal((await limiter.status()).ceiling, 18);
});

test("a refused auto warns once until it succeeds", async () => {
  const { feed, host, log } = setup({ limit: null, override: 11 });
  host.autoAccepted = false;
  for (let i = 0; i < 3; i += 1) await feed();
  assert.equal(log.warn.filter((line) => /back to auto/.test(line)).length, 1);
  host.autoAccepted = true;
  await feed();
  assert.equal(log.warn.filter((line) => /back to auto/.test(line)).length, 1);
});

test("release with no hold does not ask for a recheck", async () => {
  const { limiter, log } = setup();
  await limiter.release();
  assert.equal(log.raised, 0);
});

test("current returns a copy", () => {
  const { limiter } = setup({ limit: 9 });
  limiter.current().limit = 1;
  assert.equal(limiter.current().limit, 9);
});

test("a hold pins the limit until it runs out, then the rule resumes", async () => {
  const { limiter, feed, sets, journal, clock, log } = setup();
  const held = await limiter.hold(10, 2);
  assert.deepEqual([held.limit, held.hold], [10, { limit: 10, until: START + 2 * 60 * MINUTE }]);
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source]), [[6, 10, "hold"]]);
  assert.equal(log.raised, 1);
  await feed({ load: 3 });
  assert.equal((await limiter.status()).limit, 10, "held: the overloaded sample changed nothing");
  clock.now = START + 2 * 60 * MINUTE;
  await feed({ load: 3 });
  // The hold gave the earlier limit of 6 back, and the overloaded sample lowered that by 2.
  assert.equal((await limiter.status()).limit, 4);
  assert.equal((await limiter.status()).hold, null);
  assert.deepEqual(journal().map((row) => [row.from, row.to, row.source]), [[6, 4, "rule"], [10, 6, "release"], [6, 10, "hold"]]);
  assert.deepEqual(sets, []);
});

test("a hold below the limit does not ask for a recheck", async () => {
  const { limiter, log, sets } = setup();
  await limiter.hold(3, 2);
  assert.equal((await limiter.status()).limit, 3);
  assert.deepEqual([log.raised, sets], [0, []]);
});

test("a hold that ran out while the plugin was off is dropped at the first sample", async () => {
  const { limiter, feed, clock } = setup();
  await limiter.hold(6, 1);
  clock.now = START + 5 * 60 * MINUTE;
  await feed({ load: 2.5 });
  assert.equal((await limiter.status()).limit, 4);
});

test("release ends a hold at once and asks for a recheck", async () => {
  const { limiter, feed, log } = setup();
  await limiter.hold(6, 8);
  const before = log.raised;
  assert.equal((await limiter.release()).hold, null);
  assert.equal(log.raised, before + 1);
  await feed({ load: 2.5 });
  assert.equal((await limiter.status()).limit, 4);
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

test("a hold while the host cannot be read is refused", async () => {
  const { limiter, host } = setup();
  host.readable = false;
  await assert.rejects(limiter.hold(5, 1), /cannot be read right now/);
});

test("load that BB did not cause leaves the limit alone", async () => {
  const { feed, limiter } = setup();
  await feed({ load: 2.5, cpu: 90, bb: { cpu: 20 } });
  assert.equal((await limiter.status()).limit, 6);
  await feed({ load: 2.5, cpu: 90, bb: null });
  assert.equal((await limiter.status()).limit, 4, "unknown share: not treated as foreign");
});

test("stuck at the minimum raises one signal, and no second one within half an hour", async () => {
  const { feed, log, sets } = setup({ limit: 2 });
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

test("status reports the subthread limit, the ceiling, the bounds, the automatic limit and the newest change", async () => {
  const { limiter, feed } = setup();
  await feed({ load: 1.7 });
  const status = await limiter.status();
  assert.deepEqual(
    { ...status, last: [status.last.from, status.last.to, status.last.cause] },
    { available: true, hostId: HOST, limit: 5, ceiling: 18, automatic: 18, auto: true, hold: null, min: 2, max: 12, last: [6, 5, "load"] },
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

test("a state saved by the old limiter, with lastSeen and no limit, reads as not migrated and keeps its rule state", () => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  for (const sql of LIMIT_MIGRATIONS) db.exec(sql);
  db.prepare("INSERT INTO state (key, value) VALUES ('limiter', ?)").run(
    JSON.stringify({ rule: { calm: 1, sinceLowered: 2, floorStreak: 0 }, hold: null, lastStuckAt: null, lastSeen: 11 }),
  );
  const state = createLimitStore(db).state();
  assert.deepEqual([state.limit, state.hostId, state.ceilingReleased, state.rule.calm], [null, null, false, 1]);
  assert.equal("lastSeen" in state, false);
});

// A hold that ends gives the limit it replaced back. Limit 11, host automatic 18.
const HOLD_MS = 2 * 60 * MINUTE;
const releaseRows = (rows) => rows.filter((row) => row.source === "release");

test("release gives the limit that was in force before the hold back, and journals it once", async () => {
  const { limiter, journal, log } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  assert.equal((await limiter.status()).limit, 3);
  const raisedBefore = log.raised;
  const after = await limiter.release();
  assert.deepEqual([after.limit, after.hold], [11, null]);
  assert.deepEqual(journal()[0], { at: START, from: 3, to: 11, source: "release", cause: null, load1: null, load5: null, pressure: null, thermal: null, bbShare: null });
  assert.equal(log.raised - raisedBefore, 1);
  assert.equal(limiter.current().limit, 11);
});

test("a second hold keeps the first previous limit", async () => {
  const { limiter } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  await limiter.hold(5, 2);
  assert.equal((await limiter.release()).limit, 11);
});

test("a hold that expires at a sample gives the previous limit back", async () => {
  const { limiter, clock, log, journal, feed } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  clock.now = START + HOLD_MS + 1;
  const raisedBefore = log.raised;
  await limiter.onSample(sample());
  assert.equal((await limiter.status()).limit, 11);
  assert.deepEqual(releaseRows(journal()).map((row) => [row.from, row.to]), [[3, 11]]);
  assert.equal(log.raised - raisedBefore, 1);
  await feed();
  assert.equal(releaseRows(journal()).length, 1);
});

test("an expired hold noticed by status gives the limit back once, even for two concurrent calls", async () => {
  const { limiter, clock, journal, log } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  clock.now = START + HOLD_MS + 1;
  const raisedBefore = log.raised;
  const [first, second] = await Promise.all([limiter.status(), limiter.status()]);
  assert.deepEqual([first.limit, second.limit, first.hold, second.hold], [11, 11, null, null]);
  assert.equal((await limiter.status()).limit, 11);
  assert.equal(releaseRows(journal()).length, 1);
  assert.equal(log.raised - raisedBefore, 1);
  assert.equal(limiter.current().limit, 11);
});

test("the previous limit is capped at what the host enforces now", async () => {
  const { limiter, host, journal } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  host.override = 8;
  const after = await limiter.release();
  assert.equal(after.limit, 8);
  assert.deepEqual(journal()[0], { at: START, from: 3, to: 8, source: "release", cause: null, load1: null, load5: null, pressure: null, thermal: null, bbShare: null });
});

test("with the host unreadable the previous limit comes back uncapped", async () => {
  const { limiter, host } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  host.readable = false;
  await limiter.release();
  assert.equal(limiter.current().limit, 11);
});

test("a hold saved by 0.3.0 has no previous limit: ending it leaves the limit and writes no row", async () => {
  const { limiter, store, journal } = setup({ limit: 3 });
  store.saveState({ ...INITIAL_LIMITER_STATE, limit: 3, hostId: HOST, ceilingReleased: true, hold: { limit: 3, until: START + HOLD_MS } });
  const after = await limiter.release();
  assert.deepEqual([after.limit, after.hold], [3, null]);
  assert.deepEqual(releaseRows(journal()), []);
});

test("a hold at the current limit writes neither a hold nor a release row", async () => {
  const { limiter, journal } = setup({ limit: 11 });
  await limiter.hold(11, 1);
  await limiter.release();
  assert.deepEqual(journal(), []);
  assert.equal(limiter.current().limit, 11);
});

test("a limiter created over an expired saved hold gives the limit back at its first status", async () => {
  const { store, journal, clock } = setup({ limit: 11 });
  store.saveState({ ...INITIAL_LIMITER_STATE, limit: 3, hostId: HOST, ceilingReleased: true, hold: { limit: 3, until: START - 1 }, previousLimit: 11 });
  const reborn = createLimiter({
    cli: { read: async () => ({ hostId: HOST, override: null, effective: 18, automatic: 18 }), set: async () => true, setAuto: async () => true },
    store,
    settings: async () => ({ autoLimit: true, limitMin: 2, limitMax: 12, foreignSharePercent: 30 }),
    load5: () => 1,
    now: () => clock.now,
    warn() {},
    info() {},
    onChanged() {},
    onStuck() {},
    onRaised() {},
  });
  assert.equal(reborn.current().limit, 3);
  assert.equal((await reborn.status()).limit, 11);
  assert.deepEqual(releaseRows(journal()).map((row) => [row.from, row.to]), [[3, 11]]);
});

test("a hold that expires at a sample while the host now enforces 8 gives back 8", async () => {
  const { limiter, host, clock, journal } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  host.override = 8;
  clock.now = START + HOLD_MS + 1;
  await limiter.onSample(sample());
  assert.equal(limiter.current().limit, 8);
  assert.deepEqual(releaseRows(journal()).map((row) => [row.from, row.to]), [[3, 8]]);
});

test("with Auto off an expired hold gives the limit back and the rule takes no step", async () => {
  const { limiter, clock, journal } = setup({ limit: 11, settings: { autoLimit: false } });
  await limiter.hold(3, 2);
  clock.now = START + HOLD_MS + 1;
  await limiter.onSample(sample({ load: 3 }));
  assert.equal((await limiter.status()).limit, 11);
  assert.deepEqual(journal().map((row) => row.source), ["release", "hold"]);
});

test("a status that notices an expired hold reads the host once", async () => {
  const { limiter, clock, log } = setup({ limit: 11 });
  await limiter.hold(3, 2);
  clock.now = START + HOLD_MS + 1;
  const before = log.cliCalls;
  await limiter.status();
  assert.equal(log.cliCalls - before, 1);
});

test("an expired hold with no stored limit is ended without restoring and status does not throw", async () => {
  const { limiter, store, clock, journal } = setup({ limit: null });
  store.saveState({ ...INITIAL_LIMITER_STATE, hold: { limit: 3, until: START - 1 }, previousLimit: 11 });
  clock.now = START;
  const after = await limiter.status();
  assert.deepEqual([after.hold, after.limit], [null, null]);
  assert.equal(store.state().hold, null);
  assert.deepEqual(journal(), []);
});
