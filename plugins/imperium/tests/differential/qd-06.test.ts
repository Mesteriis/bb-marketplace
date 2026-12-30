import { readFileSync } from "node:fs";
// QD-06, основание 2cfe20443. Сценарии T588 с полными ошибками и пропусками T587.
import { it, expect } from "vitest";
import { createDispatcher, type DispatcherDeps } from "../../src/core/orchestration/dispatcher/dispatcher.ts";

type Input = { mode: string; patch: Record<string, unknown>; limit: number | null; timeout: string; before: boolean };
type Log = (...event: unknown[]) => void;

function failure(e: unknown) {
  if (!(e instanceof Error)) return { thrown: e };
  return { type: e.constructor.name, name: e.name, message: e.message, ...Object.fromEntries(Object.entries(e)) };
}

function adapter({ mode, before }: Input, log: Log) {
  return new Proxy({}, { get: (_, key) => (...args: unknown[]) => {
    log(key, ...args);
    if (mode === "sync") throw Error("port");
    if (mode === "async") return Promise.reject(42);
    if (mode === "result") return null;
    if (mode.startsWith("Adapter")) return { ok: false, error: { code: mode, message: "x", beforeCreation: before } };
    return { ok: true, value: 5 };
  } });
}

const invalidId = { toString() { throw 1; } };

function row(patch: Input["patch"], id: string, log: Log) {
  const values = { kind: "thread.send", effectClass: "mutating", payload: { threadId: "t", text: "" }, attempts: 1, id, ...patch };
  if (patch.id === "throws") Object.assign(values, { id: invalidId });
  if (patch.payload === "throws") Object.assign(values, { payload: { get threadId() { throw Error("parse"); } } });
  return new Proxy(values, { get(target, key) { log("row", key); return Reflect.get(target, key); } });
}

function outbox({ mode, patch }: Input, log: Log) {
  let index = 0;
  function claim() {
    index++;
    if (index === 1 && mode === "claimThrow") throw Error("claim");
    if (mode === "claimError") return { ok: false, error: { code: "busy" } };
    return { ok: true, value: index <= 21 ? [row(patch, String(index), log)] : [] };
  }
  return new Proxy({}, { get: (_, key) => (...args: unknown[]) => {
    log(key, ...args);
    if (key === "claim") return claim();
    if (mode === "writeThrow") throw Error("write");
    if (patch.db && index === 1) return { ok: false, error: { code: "busy", reason: patch.detail } };
    return { ok: true };
  } });
}

function driver(input: Input, log: Log) {
  const { mode, limit, timeout, patch } = input;
  const port = adapter(input, log);
  let ready = false, safe: string | null = "unsafe", time = 0;
  function gate(r: boolean, s: string | null) { ready = r; safe = s; }
  async function notify(row: { id: string }, outcome: unknown) {
    log("notify", row.id, outcome);
    if (mode === "hook") throw Error("hook");
    if (mode === "stop") d.stop();
    if (mode === "overlap") {
      for (const [r, s] of [[false, "unsafe"], [true, "unsafe"], [true, null]] as const) {
        gate(r, s);
        log("nested", await d.tick());
      }
    }
    if (mode === "unsafe") safe = "unsafe";
    if (mode === "unready") ready = false;
    log("end");
  }
  const deps = {
    clock: { now() { log("now", ++time); if (time === 1 && mode === "clock") throw Error("now"); return time; } },
    threads: port, federation: port, outbox: outbox(input, log), batchLimit: limit ?? undefined,
    callTimeoutMs: timeout === "null" ? null : Number(timeout),
    isReady() { log("ready", ready); return ready; },
    safeMode() { log("safe", safe); return safe; },
    // Разбор остановок (P3D-05b): единица принимается без тела, в след вызовов не входит.
    uow: { run: () => ({ ok: true }), read(fn: (reader: unknown) => unknown) {
      log("read");
      if (patch.policyThrow) throw Error("policy");
      return fn({ get(...args: unknown[]) { log("get", ...args); } });
    } },
    onOutcome: notify,
  } as unknown as DispatcherDeps;
  const d = createDispatcher(deps);
  return { d, other: createDispatcher(deps), gate };
}

async function exercise({ d, other, gate }: ReturnType<typeof driver>, log: Log) {
  try {
    log(await d.tick());
    d.start();
    other.stop();
    for (const instance of [other, d]) {
      try { instance.start(); } catch (e) { log(failure(e)); }
    }
    log(await d.tick());
    gate(true, "unsafe");
    log(await d.tick());
    gate(true, null);
    for (let k = 0; k < 2; k++) {
      try { log(await d.tick()); } catch (e) { log(failure(e)); }
    }
    d.stop();
    other.start();
  } finally { d.stop(); other.stop(); }
}

async function trace(input: Input) {
  const calls: unknown[][] = [];
  const log: Log = (...args) => { calls.push(args.map(x => x === invalidId ? { invalidId: true } : x)); };
  try { await exercise(driver(input, log), log); } catch (e) { log(failure(e)); }
  return calls;
}

const golden: { input: Input; calls: unknown[][] }[] = JSON.parse(readFileSync(new URL("./qd-06.golden.json", import.meta.url), "utf8"));

it("QD-06: порядок проверок строки, эффекты, приоритет отказов и полные итоги tick", async () => {
  expect(golden).toHaveLength(228);
  for (const { input, calls } of golden) {
    const actual = await trace(input);
    expect(actual, JSON.stringify(input)).toStrictEqual(calls);
    expect(Buffer.from(JSON.stringify(actual)).equals(Buffer.from(JSON.stringify(calls))), JSON.stringify(input)).toBe(true);
  }
});

it.each([{}, { targetNodeId: "" }])("T587: node.send без цели %j отклонён до отправки", async target => {
  const patch = { kind: "node.send", payload: { envelope: { kind: "m", payload: "x" } }, ...target };
  const calls = await trace({ mode: "ok", patch, limit: 1, timeout: "1000", before: false });
  expect(calls.filter(([op]) => op === "sendToNode")).toStrictEqual([]);
  expect(calls.filter(([op]) => op === "markFailed")).toStrictEqual([
    ["markFailed", "1", { now: 2, error: "payload_invalid" }],
    ["markFailed", "2", { now: 4, error: "payload_invalid" }],
  ]);
});
