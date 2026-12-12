// Background work tells the open screen that the data changed — once, after the caches are warm, with nothing of the
// data in the signal. Work that changed nothing says nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeSignal } from "../../src/adapters/bb/background/change-signal.ts";
import { createWarmer } from "../../src/adapters/bb/background/warm.ts";

function stand() {
  const state = { version: "1:1", log: [] as string[] };
  const around = changeSignal({ version: () => state.version, warm: async () => { state.log.push("warm"); },
    publish: source => { state.log.push(`signal ${source}`); } });
  return { state, around };
}

test("a job that changed the data: the caches are warmed, then one signal names the job", async () => {
  const { state, around } = stand();
  await around("zenmoney-sync", () => { state.version = "1:2"; state.log.push("job"); });
  assert.deepEqual(state.log, ["job", "warm", "signal zenmoney-sync"]);
});

test("a job that changed nothing warms nothing and says nothing", async () => {
  const { state, around } = stand();
  await around("ecb-rates", async () => { state.log.push("job"); });
  assert.deepEqual(state.log, ["job"]);
});

test("a job that failed after it changed the data still tells the screen, and fails as it did", async () => {
  const { state, around } = stand();
  await assert.rejects(around("cbr-eur-rates", async () => { state.version = "1:2"; throw new Error("Курсы ЦБ: 503"); }), /Курсы ЦБ: 503/u);
  assert.deepEqual(state.log, ["warm", "signal cbr-eur-rates"]);
});

test("the warming runs its steps in turn, pauses between them, and one failed step does not stop the next", async () => {
  const log: string[] = [];
  const warm = createWarmer({
    steps: [async () => { log.push("cashflow"); }, async () => { log.push("forecast"); throw new Error("сроки не посчитаны"); }, async () => { log.push("transfers"); }],
    pause: async () => { log.push("pause"); }, warn: message => log.push(message),
  });
  await warm();
  assert.deepEqual(log, ["cashflow", "pause", "forecast", "Прогрев Ledger: шаг 2 не выполнен.", "pause", "transfers", "pause"]);
});

test("a warming asked for while one runs is the same one", async () => {
  let runs = 0;
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  const warm = createWarmer({ steps: [async () => { runs++; await held; }], pause: async () => undefined, warn: () => undefined });
  const first = warm();
  const second = warm();
  release();
  await Promise.all([first, second]);
  assert.equal(runs, 1);
  await warm();
  assert.equal(runs, 2);
});
