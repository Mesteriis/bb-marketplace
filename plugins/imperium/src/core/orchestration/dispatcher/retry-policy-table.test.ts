// P3D-01 (R-09, ADR-0003 §2 «Политика диспетчера»): значения по умолчанию — константы ядра; строка retry_policy переопределяет;
// same_failure_limit диспетчер не читает (его читает надзор P6B).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { adapterError, type ThreadsPort } from "../../ports/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createOutboxRepository, enqueue } from "../../storage/outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { createDispatcher } from "./dispatcher.ts";
import { DEFAULT_RETRY_POLICY, readRetryPolicy } from "./retry-policy.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const policyRow = (scope: string, max: number, backoff: string | null, limit: number | null) =>
  st.port.run(
    "INSERT INTO retry_policy (scope, max_attempts, backoff_json, same_failure_limit, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 1, 1, 'x')",
    [scope, max, backoff, limit],
  );
const read = (kind: string) => uow.read((rd) => readRetryPolicy(rd, kind));

describe("значения по умолчанию", () => {
  it("константы ядра — литерал; пустая таблица retry_policy даёт их же", () => {
    expect(DEFAULT_RETRY_POLICY).toEqual({ maxAttempts: 5, backoffMs: [1000, 2000, 4000, 8000] });
    expect(st.port.get("SELECT COUNT(*) AS n FROM retry_policy")).toEqual({ n: 0 });
    expect(read("thread.stop")).toEqual({ maxAttempts: 5, backoffMs: [1000, 2000, 4000, 8000] });
  });
  it("строка по scope переопределяет; NULL в backoff_json — значения по умолчанию; чужой scope не мешает", () => {
    policyRow("thread.stop", 3, "[10,20]", null);
    policyRow("thread.get", 2, null, null);
    expect(read("thread.stop")).toEqual({ maxAttempts: 3, backoffMs: [10, 20] });
    expect(read("thread.get")).toEqual({ maxAttempts: 2, backoffMs: [1000, 2000, 4000, 8000] });
    expect(read("thread.archive")).toEqual(DEFAULT_RETRY_POLICY);
  });
});

describe("same_failure_limit", () => {
  it("значение 1 не меняет политику и поведение диспетчера: повторы идут как при NULL", async () => {
    const run = async (limit: number | null): Promise<(number | null)[]> => {
      const s = createTestStorage();
      try {
        expect(runMigrations({ holdBreaking: false, port: s.port, host: s.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
        const u = createUnitOfWork(s.port, () => null);
        s.port.run("INSERT INTO retry_policy (scope, max_attempts, backoff_json, same_failure_limit, created_at, updated_at, created_by) VALUES ('thread.stop', 4, '[1000,2000]', ?, 1, 1, 'x')", [limit]);
        expect(u.run((tx) => enqueue(tx, { id: "o1", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "t" }, dedupeKey: "k", createdAt: 1, createdBy: "x" })).ok).toBe(true);
        let now = 10_000;
        const threads = { stopThread: async () => ({ ok: false as const, error: adapterError("AdapterUnavailable", "нет") }) } as unknown as ThreadsPort;
        const d = createDispatcher({ recoverStops: () => undefined, uow: u, outbox: createOutboxRepository(u), clock: { now: () => now }, threads, federation: undefined as never, isReady: () => true, safeMode: () => null });
        d.start();
        const nextAts: (number | null)[] = [];
        for (let i = 0; i < 3; i++) {
          await d.tick();
          nextAts.push(s.port.get<{ next_at: number | null }>("SELECT next_at FROM outbox WHERE id = 'o1'")?.next_at ?? null);
          now = nextAts[i] as number;
        }
        d.stop();
        return nextAts;
      } finally {
        s.close();
      }
    };
    expect(await run(1)).toEqual([11_000, 13_000, 15_000]);
    expect(await run(null)).toEqual([11_000, 13_000, 15_000]);
  });
});
