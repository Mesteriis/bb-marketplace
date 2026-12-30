// P6A-04, проверки (7), (14) и R27-27: запись снимка с событием; прежняя строка не меняется.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { buildSnapshot } from "./assemble.ts";
import { preflight } from "./preflight.ts";
import { recordSnapshot } from "./store.ts";
import { HEADER, observed, revision, sources } from "./fixtures.ts";

let st: TestStorage;
let uow: UnitOfWork;
let eventNo: number;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  eventNo = 0;
});
afterEach(() => st.close());

const snapshot = (header: Record<string, unknown> = {}, rev = revision()) => {
  const r = preflight(rev, sources() as never);
  if (!r.ok) throw new Error(r.code);
  return buildSnapshot({ header: { ...HEADER, ...header }, requested: r.requested, observed: observed() as never, registrations: { a: "reg-a", b: "reg-b" } });
};
const ctx = () => ({ eventId: `ev-${++eventNo}`, originNodeId: "n1", sourceTs: 190, receivedTs: 200, correlationId: "cr-1", actor: { kind: "identity", id: "executor" } });
const record = (s = snapshot()) => uow.run((tx) => recordSnapshot(tx, ctx(), s));
const rows = () => st.port.all<Record<string, unknown>>("SELECT * FROM effective_agent_config ORDER BY id");
const events = () => st.port.all<Record<string, unknown>>("SELECT action, confidence, entity_refs_json, payload_json, actor_json, correlation_id, source_ts, result FROM event ORDER BY seq");

describe("запись снимка", () => {
  it("строка с четырьмя JSON и одно событие с телом из трёх полей", () => {
    const s = snapshot();
    expect(record(s)).toEqual({ ok: true, value: { ok: true, id: "cfg-1", created: true } });
    const [row] = rows();
    expect(row).toMatchObject({ id: "cfg-1", attempt_id: "at-1", config_hash: s.config_hash, created_at: 200, created_by: "executor" });
    expect(JSON.parse(row!.snapshot_json as string)).toEqual(s);
    expect(JSON.parse(row!.requested_json as string)).toEqual(s.requested);
    expect(JSON.parse(row!.observed_json as string)).toEqual(s.applied);
    expect(JSON.parse(row!.diff_json as string)).toEqual(s.diff);
    expect(events()).toEqual([{
      action: "effective_config.recorded", confidence: "observed", correlation_id: "cr-1", source_ts: 190, result: "ok",
      actor_json: '{"id":"executor","kind":"identity"}',
      entity_refs_json: '[{"id":"cfg-1","rev":1,"type":"effective_agent_config"}]',
      payload_json: `{"attempt_id":"at-1","config_hash":"${s.config_hash}","id":"cfg-1"}`,
    }]);
    expect(events()[0]!.payload_json).not.toContain("jira");
  });

  it("повтор того же идентификатора с теми же байтами — строк и событий +0", () => {
    record();
    expect(record()).toEqual({ ok: true, value: { ok: true, id: "cfg-1", created: false } });
    expect([rows().length, events().length]).toEqual([1, 1]);
  });

  it("тот же идентификатор с другими байтами → snapshot_conflict, строка прежняя побайтно", () => {
    record();
    const before = JSON.stringify(rows());
    expect(record(snapshot({ taken_at: 101 }))).toEqual({ ok: true, value: { ok: false, code: "snapshot_conflict" } });
    expect([JSON.stringify(rows()), events().length]).toEqual([before, 1]);
  });

  it("(A77) ревизии профиля 1 и 2 → две строки, первая побайтно прежняя", () => {
    record();
    const first = JSON.stringify(rows()[0]);
    record(snapshot({ id: "cfg-2", profile_revision_id: "rev-02" }, revision({ "model.reasoning_level": "high" })));
    expect(rows().map((r) => r.id)).toEqual(["cfg-1", "cfg-2"]);
    expect(JSON.stringify(rows()[0])).toBe(first);
    expect(rows()[1]!.config_hash).not.toBe(rows()[0]!.config_hash);
  });

  it("сбой записи события → строки нет", () => {
    st.port.run("CREATE TRIGGER no_event BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'нет'); END");
    expect(record().ok).toBe(false);
    expect(rows()).toEqual([]);
  });
});
