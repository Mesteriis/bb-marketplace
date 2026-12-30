// D756. Эталон снят на 946b5dbe1 (до разбора enqueue, move, release, cancel в src/core/storage/outbox.ts).
// Закрытый перебор состояний и входов каждой функции; сравниваются исход и код отказа, все строки outbox целиком,
// число событий и каждое обращение порта по порядку с параметрами. Эталон — байты p3d-01c-outbox.golden.json.
// D1378, уборка: на 4 125 сценариях до уборки (a1f680e23) и после сверены исходы, строки outbox, число событий
// и порядок обращений с параметрами. В 703 сценариях изменился только прежний SELECT: он читает ещё kind и dedupe_key
// для различения намерения уборки. Остальные наблюдения сохранены побайтно.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../support/sqlite-port.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { cancelInTx, createOutboxRepository, enqueue, markDoneInTx, type OutboxIntent } from "../../src/core/storage/outbox.ts";
import type { SqlParams, SqlPort } from "../../src/core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";

const SLOW = 180_000;
const GOLDEN = fileURLToPath(new URL("./p3d-01c-outbox.golden.json", import.meta.url));

let st: TestStorage;
let calls: unknown[] = [];
/** Подмена очередного обращения: проигранная гонка условного обновления или пропавшая после конфликта строка. */
let lost: "update" | "existing" | null = null;
let uow: UnitOfWork;
beforeAll(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const port: SqlPort = {
    run(sql: string, params?: SqlParams) {
      calls.push(["run", sql, params ?? null]);
      return lost === "update" && sql.startsWith("UPDATE outbox") ? { changes: 0, lastInsertRowid: 0 } : st.port.run(sql, params);
    },
    get<T>(sql: string, params?: SqlParams) {
      calls.push(["get", sql, params ?? null]);
      return lost === "existing" && sql.includes("dedupe_key = ?") ? undefined : st.port.get<T>(sql, params);
    },
    all<T>(sql: string, params?: SqlParams) {
      calls.push(["all", sql, params ?? null]);
      return st.port.all<T>(sql, params);
    },
    transaction<T>(fn: (immediate?: boolean) => T, options?: { immediate?: boolean }) {
      calls.push(["begin", options ?? null]);
      try {
        const value = st.port.transaction(fn, options);
        calls.push(["commit"]);
        return value;
      } catch (error) {
        calls.push(["rollback"]);
        throw error;
      }
    },
  };
  uow = createUnitOfWork(port, () => null);
});
afterAll(() => st.close());

const STATES = [null, "pending", "inflight", "done", "unknown", "failed", "cancelled"] as const;
const CLASSES = ["read", "idempotent", "mutating"] as const;
const NOWS = [500, -1] as const;
const ERRORS = [undefined, " ", "причина"] as const;
const RECONCILIATIONS = [undefined, " ", "present", "absent_confirmed"] as const;

function product(...axes: readonly (readonly unknown[])[]): unknown[][] {
  return axes.reduce<unknown[][]>((acc, axis) => acc.flatMap((head) => axis.map((value) => [...head, value])), [[]]);
}

const insert = (row: { id: string; kind: string; cls: string; state: string; dedupe: string; target?: string | null; payload?: string }) =>
  st.port.run(
    "INSERT INTO outbox (id, kind, target_node_id, effect_class, payload_json, dedupe_key, state, attempts, next_at, last_error, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 10, 'before', 1, 1, 'x')",
    [row.id, row.kind, row.target ?? null, row.cls, row.payload ?? "{}", row.dedupe, row.state],
  );

/** Один случай: чистая таблица, заготовка строки, вызов и всё наблюдаемое после него. */
function observe(before: () => void, act: () => unknown, fault: typeof lost = null): string {
  st.port.run("DELETE FROM outbox");
  before();
  calls = [];
  lost = fault;
  let out: unknown;
  try {
    out = { value: act() };
  } catch (error) {
    const e = error as { name?: string; message?: string; reason?: string; code?: string };
    out = { thrown: [e.name, e.code ?? null, e.reason ?? null, e.message] };
  }
  lost = null;
  const seen = calls;
  return JSON.stringify({
    out,
    rows: st.port.all("SELECT * FROM outbox ORDER BY id"),
    events: st.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM event")!.n,
    calls: seen,
  });
}

const seeded = (state: string | null, cls: string) => () => {
  if (state !== null) insert({ id: "o1", kind: "k", cls, state, dedupe: "dk" });
};

function moveCases(): string[] {
  const repo = createOutboxRepository(uow);
  const ops = ["markDone", "markFailed", "markUnknown"] as const;
  const cases = product(ops, STATES, CLASSES, NOWS, ERRORS, RECONCILIATIONS).map(([op, state, cls, now, error, reconciliation]) =>
    observe(seeded(state as string | null, cls as string), () =>
      repo[op as (typeof ops)[number]]("o1", { now: now as number, error: error as string | undefined, reconciliation: reconciliation as string | undefined })));
  const raced = product(ops, ["inflight", "unknown"], CLASSES).map(([op, state, cls]) =>
    observe(seeded(state as string, cls as string), () => repo[op as (typeof ops)[number]]("o1", { now: 500, error: "e", reconciliation: "present" }), "update"));
  const inTx = STATES.map((state) => observe(seeded(state, "mutating"), () => uow.run((tx) => markDoneInTx(tx, "o1", { now: 500, reconciliation: "present" }))));
  return [...cases, ...raced, ...inTx];
}

function releaseCases(): string[] {
  const repo = createOutboxRepository(uow);
  const cases = product(STATES, CLASSES, NOWS, [900, 1.5], ERRORS, RECONCILIATIONS).map(([state, cls, now, nextAt, error, reconciliation]) =>
    observe(seeded(state as string | null, cls as string), () =>
      repo.release("o1", { now: now as number, nextAt: nextAt as number, error: error as string | undefined, reconciliation: reconciliation as string | undefined })));
  const raced = product(["inflight", "unknown"], CLASSES).map(([state, cls]) =>
    observe(seeded(state as string, cls as string), () => repo.release("o1", { now: 500, nextAt: 900, reconciliation: "absent_confirmed" }), "update"));
  return [...cases, ...raced];
}

function cancelCases(): string[] {
  const repo = createOutboxRepository(uow);
  const cases = product(STATES, CLASSES, NOWS, ERRORS, [...RECONCILIATIONS, "owner_decided"]).map(([state, cls, now, error, reconciliation]) =>
    observe(seeded(state as string | null, cls as string), () =>
      repo.cancel("o1", { now: now as number, error: error as string | undefined, reconciliation: reconciliation as string | undefined })));
  const raced = product(["pending", "unknown"], CLASSES).map(([state, cls]) =>
    observe(seeded(state as string, cls as string), () => repo.cancel("o1", { now: 500, error: "e", reconciliation: "owner_decided" }), "update"));
  const inTx = STATES.map((state) => observe(seeded(state, "mutating"), () => uow.run((tx) => cancelInTx(tx, "o1", { now: 500, error: "e" }))));
  return [...cases, ...raced, ...inTx];
}

const intent = (over: Record<string, unknown> = {}): OutboxIntent => ({
  id: "o1", kind: "k", effectClass: "mutating", payload: { b: 2, a: 1 }, dedupeKey: "dk", createdAt: 100, createdBy: "who", ...over,
}) as OutboxIntent;
const put = (value: OutboxIntent) => () => uow.run((tx) => enqueue(tx, value));

/** Тело, чьё чтение бросает не `CanonicalJsonError`. */
const exploding = new Proxy({}, { ownKeys: () => { throw new TypeError("чтение тела"); } });

function enqueueValidationCases(): string[] {
  const axes = product(
    ["o1", "  ", 7], ["k", ""], ["mutating", "x"], ["dk", ""], ["who", " "], [100, -1], [undefined, 200, 1.5], [{ a: 1 }, { a: Number.NaN }, exploding],
  );
  return axes.map(([id, kind, effectClass, dedupeKey, createdBy, createdAt, nextAt, payload]) =>
    observe(() => undefined, put(intent({ id, kind, effectClass, dedupeKey, createdBy, createdAt, nextAt, payload }))));
}

function enqueueDuplicateCases(): string[] {
  const existing = [
    {}, { kind: "other" }, { cls: "read" }, { target: "n2" }, { target: "n3" }, { payload: '{"a":9}' }, { id: "old" },
  ] as const;
  const cases = product(existing, [undefined, "n2"], CLASSES).map(([row, target, cls]) =>
    observe(
      () => void insert({ id: "o1", kind: "k", cls: cls as string, state: "done", dedupe: "dk", payload: '{"a":1,"b":2}', ...(row as object) }),
      put(intent({ effectClass: cls, targetNodeId: target, correlationId: "corr", causationId: "cause", createdAt: 999 })),
    ));
  const fresh = product([undefined, "n2"], [undefined, "corr"], [undefined, "cause"], [undefined, 0, 700]).map(([targetNodeId, correlationId, causationId, nextAt]) =>
    observe(() => undefined, put(intent({ targetNodeId, correlationId, causationId, nextAt }))));
  const vanished = observe(() => void insert({ id: "old", kind: "other", cls: "read", state: "pending", dedupe: "dk" }), put(intent()), "existing");
  return [...cases, ...fresh, vanished];
}

/** Повторяющиеся наблюдения записаны один раз; порядок случаев — порядок перебора. */
function serialize(groups: Readonly<Record<string, readonly string[]>>): string {
  const table: string[] = [];
  const index = new Map<string, number>();
  const at = (value: string): number => {
    let found = index.get(value);
    if (found === undefined) index.set(value, (found = table.push(value) - 1));
    return found;
  };
  const runs = Object.entries(groups).map(([name, seen]) => `"${name}":${JSON.stringify(seen.map(at))}`);
  return `{\n${runs.join(",\n")},\n"observations":[\n${table.join(",\n")}\n]\n}\n`;
}

describe("D756: разбор функций outbox.ts не меняет поведения", () => {
  it("перебор enqueue, markDone/Failed/Unknown, release, cancel совпадает с эталоном побайтно", () => {
    const groups = {
      enqueueValidation: enqueueValidationCases(), enqueueDuplicate: enqueueDuplicateCases(), move: moveCases(), release: releaseCases(), cancel: cancelCases(),
    };
    expect(Object.fromEntries(Object.entries(groups).map(([name, seen]) => [name, seen.length]))).toEqual({
      enqueueValidation: 864, enqueueDuplicate: 67, move: 1537, release: 1014, cancel: 643,
    });
    expect(serialize(groups)).toBe(readFileSync(GOLDEN, "utf8"));
  }, SLOW);
});
