// P4-13 (7): диагностика узла. О проектах ничего не отдаёт.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { recordHostPreflight } from "../assurance/environment/record.ts";
import { readDiagnostics } from "./diagnostics-read.ts";

function open(): TestStorage {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  return st;
}
const put = (st: TestStorage, table: string, row: Record<string, SqlValue>) => {
  const all = { created_at: 1, updated_at: 1, created_by: "seed", ...row };
  const columns = Object.keys(all);
  st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
};
const environment = (st: TestStorage, nodeId: string, hostId: string, over: Record<string, SqlValue> = {}) =>
  put(st, "host_environment", { node_id: nodeId, host_id: hostId, env_mode: "P", isolation: "gateway_only", method: "unavailable", evidence_level: "none", at: 5, ...over });
const attempt = (st: TestStorage, id: string, thread: string | null) =>
  put(st, "execution_attempt", { id, task_id: id, assignment_id: "a", attempt_no: 1, node_id: "n1", thread_id: thread, fence_epoch: 1, fence_attempt: 1, execution_state: "running" });
const intent = (st: TestStorage, id: string, state: string) =>
  put(st, "outbox", { id, kind: "k", effect_class: "mutating", payload_json: "{\"secret\":\"SECRET-CANARY-1\"}", dedupe_key: id, state });

let st: TestStorage;
beforeEach(() => {
  st = open();
});
afterEach(() => st.close());

const read = (nodeId: unknown = "n1") => readDiagnostics(st.port, { nodeId });

describe("диагностика", () => {
  it("(7) пустая база с одной средой: unconfigured, четыре значения, тредов 0", () => {
    environment(st, "n1", "h1");
    expect(read()).toEqual({
      ok: true,
      value: {
        owner: { state: "unconfigured" },
        start: null, pairs: null, hold: null, node: null, dispatcher: null, ownerProofEnabled: null,
        environment: [{ hostId: "h1", envMode: "P", isolation: "gateway_only", topologyChecked: false, method: "unavailable", evidenceLevel: "none", at: 5, current: null, reasons: null, unverified: null }],
        environmentPending: null,
        threadsBound: 0,
        outboxOpen: 0,
      },
    });
  });

  it("среды только этого узла по hostId; тредом считается непустой thread_id; открытые намерения — три состояния", () => {
    environment(st, "n1", "h2", { env_mode: "G", isolation: "enforced", topology_checked: 1 });
    environment(st, "n1", "h1");
    environment(st, "n2", "h0");
    attempt(st, "x1", "th1");
    attempt(st, "x2", "");
    attempt(st, "x3", null);
    attempt(st, "x4", "th4");
    for (const state of ["pending", "inflight", "unknown", "done", "failed", "cancelled"]) intent(st, state, state);
    const r = read();
    expect(r.ok && [r.value.environment.map((e) => e.hostId), r.value.environment[1]?.topologyChecked, r.value.threadsBound, r.value.outboxOpen]).toEqual([["h1", "h2"], true, 2, 3]);
    expect(JSON.stringify(r)).not.toContain("SECRET-CANARY");
  });

  it("состояние владельца: настроен и все ключи отозваны", () => {
    put(st, "owner_credential", { id: "k1", kind: "webauthn" });
    expect(read()).toMatchObject({ value: { owner: { state: "configured" } } });
    st.port.run("UPDATE owner_credential SET revoked_at = 2");
    expect(read()).toMatchObject({ value: { owner: { state: "no_active_credential" } } });
  });

  it.each(["", "  ", 1, undefined])("nodeId %j → invalid_input", (nodeId) => {
    expect(readDiagnostics(st.port, { nodeId })).toEqual({ ok: false, code: "invalid_input" });
  });

  it("лишнее поле входа → invalid_input", () => {
    expect(readDiagnostics(st.port, { nodeId: "n1", projectId: "p1" })).toEqual({ ok: false, code: "invalid_input" });
  });

  it("(6) чтение ничего не пишет", () => {
    const state = () => st.port.get("SELECT total_changes() AS n");
    const before = state();
    read();
    expect(state()).toEqual(before);
  });
});

// T1531 (D1061): причины и непроверенное — только у записи текущего запуска; «проверка идёт» подаёт адаптер.
describe("причины записи среды и идущая проверка", () => {
  const record = (hostId: string, bootId: string) => expect(recordHostPreflight(
    { uow: createUnitOfWork(st.port, () => null), nodeId: "n1", bootId, clock: { now: () => 7 }, newId: () => `ev-${hostId}` },
    {
      preflight: {
        hostId, env_mode: "P", isolation: "gateway_only", topology_checked: false, evidence_level: "none", method: "unavailable",
        unavailable_on_host: false, reasons: ["same_server"], facts: {} as never, factsKey: "",
      },
      collected: { unverified: ["os_user_unverified"], permissions: [], unanswered: [] }, hostProbe: "disabled",
    },
  )).toMatchObject({ ok: true });
  const value = (sources: Parameters<typeof readDiagnostics>[2]) => {
    const r = readDiagnostics(st.port, { nodeId: "n1" }, sources);
    if (!r.ok) throw new Error(r.code);
    return r.value;
  };

  it("текущая запись несёт коды причин и непроверенного, запись прошлого запуска — null", () => {
    record("h1", "b1");
    record("h2", "b0");
    expect(value({ bootId: () => "b1" }).environment.map((row) => [row.hostId, row.current, row.reasons, row.unverified])).toEqual([
      ["h1", true, ["same_server", "g2_unverified"], ["os_user_unverified"]],
      ["h2", false, null, null],
    ]);
  });

  it("environmentPending — значение порта; порта нет — null", () => {
    expect([value({ environmentPending: () => true }).environmentPending, value({ environmentPending: () => false }).environmentPending, value({}).environmentPending])
      .toEqual([true, false, null]);
  });
});

describe("разделы чужих поставщиков (D749)", () => {
  const value = (sources: Parameters<typeof readDiagnostics>[2]) => {
    const r = readDiagnostics(st.port, { nodeId: "n1" }, sources);
    if (!r.ok) throw new Error(r.code);
    return r.value;
  };

  it("поданный раздел идёт в ответ как есть, порт вызывается один раз с узлом", () => {
    environment(st, "n1", "h1");
    const parts = { start: { kind: "ready" }, pairs: { list: [] }, hold: { held: 1 }, node: { nodeId: "n1" }, environment: [] as never[] };
    const calls: [string, string][] = [];
    const port = <K extends keyof typeof parts>(name: K) => (nodeId: string): (typeof parts)[K] => (calls.push([name, nodeId]), parts[name]);
    const v = value({ start: port("start"), pairs: port("pairs"), hold: port("hold"), node: port("node"), environment: port("environment"), ownerProofEnabled: () => false });
    for (const name of Object.keys(parts) as (keyof typeof parts)[]) expect(v[name]).toBe(parts[name]);
    expect(v.ownerProofEnabled).toBe(false);
    expect(calls).toEqual([["start", "n1"], ["pairs", "n1"], ["hold", "n1"], ["node", "n1"], ["environment", "n1"]]);
  });

  it("порта нет — null; поданы не все — остальные null", () => {
    const v = value({ hold: () => ({ held: 0 }) });
    expect([v.start, v.pairs, v.hold, v.node, v.ownerProofEnabled, v.environment]).toEqual([null, null, { held: 0 }, null, null, []]);
  });

  it("состояние диспетчера приходит с собственного узла как показание текущего запуска", () => {
    const health = {
      startedAt: 0, finishedAt: null, running: true, failed: false,
      storage: "ok", bb: "ok", work: null, commandsSince: null, signalsSince: null,
      alert: { cause: "pass_hung", since: 0, minutes: 5 },
    } as const;
    const sources = { dispatcher: (nodeId: string) => nodeId === "n1" ? health : null };
    expect(value(sources)).toMatchObject({ dispatcher: health });
    expect(readDiagnostics(st.port, { nodeId: "n2" }, sources)).toMatchObject({ ok: true, value: { dispatcher: null } });
  });

  it("на негодном входе порты не вызываются", () => {
    let calls = 0;
    readDiagnostics(st.port, { nodeId: "" }, { start: () => ((calls += 1), {}) });
    expect(calls).toBe(0);
  });
});

describe("рост по числу попыток и намерений", () => {
  it("линейный", () => {
    expectLinearGrowth((size) => {
      const big = open();
      big.port.transaction(() => {
        for (let i = 0; i < size; i += 1) {
          attempt(big, `a${i}`, `th${i}`);
          intent(big, `o${i}`, "pending");
          environment(big, "n1", `h${i}`);
        }
      });
      return () => void readDiagnostics(big.port, { nodeId: "n1" });
    }, { sizes: [2000, 4000, 8000, 16000] });
  }, HANG_MS);
});
