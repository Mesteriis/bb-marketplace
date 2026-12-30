// P3D-01 (T192, T184 R-03): переходы release и cancel outbox. Ожидания — литералы из ADR-0003 §2, §4.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork } from "./unit-of-work.ts";
import { createOutboxRepository, type OutboxRepository } from "./outbox.ts";

let st: TestStorage;
let outbox: OutboxRepository;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  outbox = createOutboxRepository(createUnitOfWork(st.port, () => null));
});
afterEach(() => st.close());

const raw = (id: string, state: string, effectClass: string) =>
  st.port.run(
    "INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'k', ?, '{}', ?, ?, 2, 0, 1, 1, 'x')",
    [id, effectClass, `dk-${id}`, state],
  );
const row = (id: string) => st.port.get<{ state: string; next_at: number | null; last_error: string | null; completed_at: number | null }>(
  "SELECT state, next_at, last_error, completed_at FROM outbox WHERE id = ?", [id]);
const code = (r: { ok: boolean; error?: { code: string; reason?: string } }) => (r.ok ? "ok" : `${r.error?.code}:${r.error?.reason}`);

describe("release", () => {
  it("inflight read и idempotent → pending с заданным next_at", () => {
    raw("r", "inflight", "read");
    raw("i", "inflight", "idempotent");
    expect(outbox.release("r", { now: 100, nextAt: 1100, error: "таймаут" }).ok).toBe(true);
    expect(outbox.release("i", { now: 100, nextAt: 2100, error: "таймаут" }).ok).toBe(true);
    expect(row("r")).toEqual({ state: "pending", next_at: 1100, last_error: "таймаут", completed_at: null });
    expect(row("i")).toEqual({ state: "pending", next_at: 2100, last_error: "таймаут", completed_at: null });
  });

  it("inflight mutating release нельзя: illegal_transition, строка не меняется", () => {
    raw("m", "inflight", "mutating");
    expect(code(outbox.release("m", { now: 100, nextAt: 200 }))).toBe("invalid_argument:illegal_transition");
    expect(row("m")?.state).toBe("inflight");
  });

  it("unknown mutating → pending только с reconciliation=absent_confirmed", () => {
    raw("m", "unknown", "mutating");
    expect(code(outbox.release("m", { now: 100, nextAt: 200 }))).toBe("invalid_argument:reconciliation_required");
    expect(code(outbox.release("m", { now: 100, nextAt: 200, reconciliation: "found" }))).toBe("invalid_argument:reconciliation_required");
    expect(row("m")?.state).toBe("unknown");
    expect(outbox.release("m", { now: 100, nextAt: 200, reconciliation: "absent_confirmed" }).ok).toBe(true);
    expect(row("m")).toEqual({ state: "pending", next_at: 200, last_error: "absent_confirmed", completed_at: null });
  });

  it("прочие пары — illegal_transition (read unknown невозможен, pending/done/failed/cancelled)", () => {
    const cases: [string, string][] = [
      ["pending", "read"], ["done", "idempotent"], ["failed", "mutating"], ["cancelled", "mutating"], ["unknown", "read"], ["unknown", "idempotent"],
    ];
    for (const [s, c] of cases) {
      raw(`${s}-${c}`, s, c);
      expect(code(outbox.release(`${s}-${c}`, { now: 100, nextAt: 200, reconciliation: "absent_confirmed" }))).toBe("invalid_argument:illegal_transition");
      expect(row(`${s}-${c}`)?.state).toBe(s);
    }
  });

  it("неверные аргументы и неизвестная строка", () => {
    raw("r", "inflight", "read");
    expect(code(outbox.release("r", { now: 100, nextAt: -1 }))).toBe("invalid_argument:next_at_invalid");
    expect(code(outbox.release("r", { now: 1.5, nextAt: 5 }))).toBe("invalid_argument:now_invalid");
    expect(code(outbox.release("nope", { now: 100, nextAt: 5 }))).toBe("invalid_argument:not_found");
    expect(row("r")?.state).toBe("inflight");
  });
});

describe("cancel", () => {
  it("pending любого класса → cancelled (mutating после карантина — unknown, см. следующий тест)", () => {
    for (const c of ["read", "idempotent", "mutating"]) {
      raw(`p-${c}`, "pending", c);
      expect(outbox.cancel(`p-${c}`, { now: 300, error: "владелец отменил" }).ok).toBe(true);
      expect(row(`p-${c}`)).toEqual({ state: "cancelled", next_at: 0, last_error: "владелец отменил", completed_at: 300 });
    }
  });

  it("unknown → cancelled только со сверкой absent_confirmed или owner_decided (R-10, ADR-0003 §2)", () => {
    raw("u", "unknown", "mutating");
    expect(code(outbox.cancel("u", { now: 300, error: "x" }))).toBe("invalid_argument:reconciliation_required");
    for (const bad of ["present", "bound", "что-то-неопознанное"]) {
      expect(code(outbox.cancel("u", { now: 300, error: "x", reconciliation: bad }))).toBe("invalid_argument:illegal_transition");
      expect(row("u")?.state).toBe("unknown");
    }
    expect(outbox.cancel("u", { now: 300, error: "x", reconciliation: "owner_decided" }).ok).toBe(true);
    expect(row("u")?.state).toBe("cancelled");
    raw("u2", "unknown", "mutating");
    expect(outbox.cancel("u2", { now: 300, error: "x", reconciliation: "absent_confirmed" }).ok).toBe(true);
    expect(row("u2")?.state).toBe("cancelled");
  });

  it("mutating, переведённый карантином, — unknown, а не pending: отмена только со сверкой", () => {
    raw("q", "pending", "mutating");
    st.port.run("UPDATE outbox SET state = 'unknown' WHERE id = 'q'"); // то, что делает quarantineOutbox
    expect(code(outbox.cancel("q", { now: 300, error: "x" }))).toBe("invalid_argument:reconciliation_required");
  });

  it("inflight, done, failed, cancelled отменять нельзя; причина обязательна", () => {
    for (const s of ["inflight", "done", "failed", "cancelled"]) {
      raw(`s-${s}`, s, "idempotent");
      expect(code(outbox.cancel(`s-${s}`, { now: 300, error: "x" }))).toBe("invalid_argument:illegal_transition");
      expect(row(`s-${s}`)?.state).toBe(s);
    }
    raw("p", "pending", "read");
    expect(code(outbox.cancel("p", { now: 300 }))).toBe("invalid_argument:error_required");
    expect(row("p")?.state).toBe("pending");
  });
});
