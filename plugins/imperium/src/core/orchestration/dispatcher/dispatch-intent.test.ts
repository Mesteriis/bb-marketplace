// P3D-01 (T047, §0a.7): `queued→dispatching` и намерение запуска записываются в одной транзакции.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { beginDispatch } from "./dispatch-intent.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  for (const [id, state] of [["a1", "queued"], ["a2", "running"]] as const) {
    st.port.run(
      "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, late, rev, created_at, updated_at, created_by) VALUES (?, 't', 'as', ?, 'n', 1, 1, ?, 0, 1, 1, 1, 'x')",
      [id, id === "a1" ? 1 : 2, state],
    );
  }
});
afterEach(() => st.close());

const intent = { id: "o1", kind: "thread.spawn", effectClass: "mutating" as const, payload: { a: 1 }, dedupeKey: "spawn:a1", createdAt: 5, createdBy: "orch" };
const attempt = (id: string) => st.port.get<{ execution_state: string; rev: number }>("SELECT execution_state, rev FROM execution_attempt WHERE id = ?", [id]);
const outboxCount = () => (st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")?.n);

describe("beginDispatch", () => {
  it("queued → dispatching и строка outbox появляются вместе", () => {
    expect(uow.run((tx) => beginDispatch(tx, { attemptId: "a1", rev: 1, now: 5, intent }))).toEqual({ ok: true, value: { outboxId: "o1" } });
    expect(attempt("a1")).toEqual({ execution_state: "dispatching", rev: 2 });
    expect(outboxCount()).toBe(1);
  });

  it("обрыв после перехода откатывает оба; попытка остаётся queued без намерения", () => {
    expect(() => uow.run((tx) => { beginDispatch(tx, { attemptId: "a1", rev: 1, now: 5, intent }); throw new Error("обрыв"); })).toThrow("обрыв");
    expect(attempt("a1")).toEqual({ execution_state: "queued", rev: 1 });
    expect(outboxCount()).toBe(0);
  });

  it("недопустимый переход (не queued) и устаревшая ревизия не оставляют намерения", () => {
    expect(uow.run((tx) => beginDispatch(tx, { attemptId: "a2", rev: 1, now: 5, intent }))).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "illegal_transition" } });
    expect(uow.run((tx) => beginDispatch(tx, { attemptId: "a1", rev: 7, now: 5, intent }))).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(uow.run((tx) => beginDispatch(tx, { attemptId: "нет", rev: 1, now: 5, intent }))).toMatchObject({ ok: false, error: { reason: "not_found" } });
    expect(attempt("a1")).toEqual({ execution_state: "queued", rev: 1 });
    expect(outboxCount()).toBe(0);
  });
});
