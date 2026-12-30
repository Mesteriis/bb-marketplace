// P3D-06: единственность действующего координатора и уникальность generation — на настоящей схеме миграции 0001
// (частичный индекс coordinator_session_one_active, UNIQUE(campaign_id, generation); data-schema.md §2, ADR-0003 §8).
// Адаптер ниже только переводит отказ SQLite в код отказа домена; правило «одна active» проверяет сама база.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "../../storage/migrations/0001-initial.ts";
import { runMigrations, type MigrationDef } from "../../storage/migrate.ts";
import { SqlConstraintError, type SqlPort } from "../../storage/sql-port.ts";
import {
  activateAndStore,
  type CampaignCoordination,
  type CoordinatorSession,
  type CoordinatorStore,
  type StoreReason,
  type StoreResult,
} from "./session.ts";
import { succeedAndStore } from "./succession.ts";

const DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION];
const INSERT = "INSERT INTO coordinator_session (id, campaign_id, generation, thread_node_id, thread_id, state, retired_reason, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'test')";
const UPDATE = "UPDATE coordinator_session SET state = ?, retired_reason = ?, updated_at = 1, rev = rev + 1 WHERE id = ? AND state = ?";
/** Прежний координатор уже не в ожидаемом состоянии: откат транзакции, без записи преемника. */
class PredecessorChangedError extends Error {}

let st: TestStorage;
let port: SqlPort;

beforeEach(() => {
  st = createTestStorage();
  port = st.port;
  const r = runMigrations({ holdBreaking: false, port, host: st.host, defs: DEFS, now: () => 0 });
  if (!r.ok) throw new Error("миграция 0001 не применилась");
});
afterEach(() => st.close());

const insertRow = (row: CoordinatorSession): void => {
  port.run(INSERT, [row.id, row.campaignId, row.generation, row.threadNodeId, row.threadId, row.state, row.retiredReason]);
};
const activeCount = (campaignId: string): number =>
  port.get<{ n: number }>("SELECT COUNT(*) AS n FROM coordinator_session WHERE campaign_id = ? AND state = 'active'", [campaignId])?.n ?? 0;
const rows = (): unknown[][] =>
  port.all("SELECT id, generation, state, retired_reason FROM coordinator_session ORDER BY generation").map((r) => Object.values(r));

/** Адаптер над настоящей таблицей: отказ записи → причина; при отказе транзакция откатывается, причина читается после отката. */
function sqliteStore(): CoordinatorStore {
  const reasonOf = (campaignId: string): StoreReason => (activeCount(campaignId) > 0 ? "unique_violation" : "generation_taken");
  return {
    insertSession(row): StoreResult {
      try {
        insertRow(row);
        return { ok: true };
      } catch (e) {
        if (!(e instanceof SqlConstraintError)) throw e;
        return { ok: false, reason: reasonOf(row.campaignId) };
      }
    },
    replaceSession(expected, retired, next): StoreResult {
      try {
        port.transaction(() => {
          const changed = port.run(UPDATE, [retired.state, retired.retiredReason, retired.id, expected.state]).changes;
          if (changed !== 1) throw new PredecessorChangedError();
          insertRow(next);
        }, { immediate: true });
        return { ok: true };
      } catch (e) {
        if (e instanceof PredecessorChangedError) return { ok: false, reason: "predecessor_changed" };
        if (!(e instanceof SqlConstraintError)) throw e;
        return { ok: false, reason: reasonOf(next.campaignId) };
      }
    },
  };
}

const campaign = (sessions: CoordinatorSession[] = []): CampaignCoordination => ({
  id: "c1",
  sessions,
  decisionIds: [],
  questionIds: [],
  planRevisionId: null,
  workerRefs: [],
  awaitingDecisionIds: [],
  acceptedExecutionIds: [],
});
const cand = (id: string, generation: number) => ({ id, generation, threadNodeId: `node-${id}`, threadId: `thr-${id}` });

describe("настоящий индекс coordinator_session (миграция 0001)", () => {
  it("вторая active на кампанию отклоняется базой (SqlConstraintError), строка не записывается", () => {
    insertRow({ id: "s1", campaignId: "c1", generation: 1, state: "active", threadNodeId: "n1", threadId: "t1", retiredReason: null });
    expect(() =>
      insertRow({ id: "s2", campaignId: "c1", generation: 2, state: "active", threadNodeId: "n2", threadId: "t2", retiredReason: null }),
    ).toThrow(SqlConstraintError);
    expect(activeCount("c1")).toBe(1);
  });
});

describe("активация через настоящий индекс", () => {
  it("два создателя из одного снимка: второй отклонён индексом → coordinator_already_active; в таблице одна строка", () => {
    const store = sqliteStore();
    const snapshot = campaign();
    expect(activateAndStore(store, snapshot, cand("s1", 1)).ok).toBe(true);
    expect(activateAndStore(store, snapshot, cand("s2", 1))).toEqual({ ok: false, code: "coordinator_already_active" });
    expect(rows()).toEqual([["s1", 1, "active", null]]);
  });

  it("занятое поколение без действующего (ушедший gen 1 в таблице, снимок пуст) → stale_generation", () => {
    insertRow({ id: "old", campaignId: "c1", generation: 1, state: "retired", threadNodeId: "n0", threadId: "t0", retiredReason: "replaced" });
    expect(activateAndStore(sqliteStore(), campaign(), cand("s9", 1))).toEqual({ ok: false, code: "stale_generation" });
    expect(rows()).toEqual([["old", 1, "retired", "replaced"]]);
  });
});

describe("смена координатора через настоящий индекс (succeedAndStore)", () => {
  it("прежний уходит и преемник записывается в одной транзакции: ровно одна active, поколение 2", () => {
    const store = sqliteStore();
    const first = activateAndStore(store, campaign(), cand("g1", 1));
    if (!first.ok) throw new Error("setup");
    const r = succeedAndStore(store, first.value, { id: "g2", threadNodeId: "node-B", threadId: "thr-B" });
    expect(r.ok).toBe(true);
    expect(rows()).toEqual([
      ["g1", 1, "retired", "replaced"],
      ["g2", 2, "active", null],
    ]);
    expect(activeCount("c1")).toBe(1);
  });

  it("упавший прежний уходит с причиной main_thread_failed в таблице", () => {
    const store = sqliteStore();
    insertRow({ id: "g1", campaignId: "c1", generation: 1, state: "failed", threadNodeId: "n1", threadId: "t1", retiredReason: null });
    const r = succeedAndStore(store, campaign([{ id: "g1", campaignId: "c1", generation: 1, state: "failed", threadNodeId: "n1", threadId: "t1", retiredReason: null }]), {
      id: "g2",
      threadNodeId: "node-B",
      threadId: "thr-B",
    });
    expect(r.ok).toBe(true);
    expect(rows()).toEqual([
      ["g1", 1, "retired", "main_thread_failed"],
      ["g2", 2, "active", null],
    ]);
  });

  it("прежний увели в обход домена без преемника: смена из старого снимка отклоняется predecessor_changed, причина не перезаписана", () => {
    const store = sqliteStore();
    insertRow({ id: "g1", campaignId: "c1", generation: 1, state: "active", threadNodeId: "n1", threadId: "t1", retiredReason: null });
    port.run("UPDATE coordinator_session SET state = 'retired', retired_reason = 'operator_retired', updated_at = 1, rev = rev + 1 WHERE id = 'g1'");
    const snapshot = campaign([{ id: "g1", campaignId: "c1", generation: 1, state: "active", threadNodeId: "n1", threadId: "t1", retiredReason: null }]);
    expect(succeedAndStore(store, snapshot, { id: "g2", threadNodeId: "node-B", threadId: "thr-B" })).toEqual({ ok: false, code: "predecessor_changed" });
    expect(rows()).toEqual([["g1", 1, "retired", "operator_retired"]]);
  });

  it("гонка двух смен из одного снимка: вторая отклонена (прежний уже ушёл), таблица не меняется", () => {
    const store = sqliteStore();
    const first = activateAndStore(store, campaign(), cand("g1", 1));
    if (!first.ok) throw new Error("setup");
    expect(succeedAndStore(store, first.value, { id: "g2", threadNodeId: "node-B", threadId: "thr-B" }).ok).toBe(true);
    expect(succeedAndStore(store, first.value, { id: "g3", threadNodeId: "node-C", threadId: "thr-C" })).toEqual({ ok: false, code: "predecessor_changed" });
    expect(rows()).toEqual([
      ["g1", 1, "retired", "replaced"],
      ["g2", 2, "active", null],
    ]);
  });
});
