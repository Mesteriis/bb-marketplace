// P3A-06: outbox — транзакционная запись намерений, claim, переходы состояний, recoverOnStart, quarantineOutbox.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import type { SafeModeReason } from "./safe-mode.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { createOutboxRepository, enqueue, quarantineOutbox, readQueue, type OutboxIntent, type OutboxRepository } from "./outbox.ts";

let st: TestStorage;
let uow: UnitOfWork;
let outbox: OutboxRepository;
let mode: SafeModeReason | null;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  mode = null;
  uow = createUnitOfWork(st.port, () => mode);
  outbox = createOutboxRepository(uow);
  st.port.run("INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES ('p', 'P', 1, 1, 1, 'x')");
});
afterEach(() => st.close());

const intent = (over: Partial<OutboxIntent> = {}): OutboxIntent => ({
  id: "o1", kind: "spawn", effectClass: "mutating", payload: { task: "t1" }, dedupeKey: "spawn:t1:1",
  correlationId: "c1", createdAt: 100, createdBy: "orchestration", ...over,
});
const put = (over: Partial<OutboxIntent> = {}) => {
  const r = uow.run((tx) => enqueue(tx, intent(over)));
  expect(r.ok).toBe(true);
  return r;
};
const states = () => st.port.all<{ id: string; state: string; attempts: number }>("SELECT id, state, attempts FROM outbox ORDER BY id");
const raw = (id: string, state: string, effectClass: string, attempts = 0) =>
  st.port.run(
    "INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'k', ?, '{}', ?, ?, ?, 0, 1, 1, 'x')",
    [id, effectClass, `dk-${id}`, state, attempts],
  );

describe("enqueue", () => {
  it("(1) два enqueue с одним dedupe_key дают одну строку; второй — duplicate с id первой", () => {
    expect(put()).toEqual({ ok: true, value: { id: "o1", duplicate: false } });
    expect(put({ id: "o2" })).toEqual({ ok: true, value: { id: "o1", duplicate: true } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 1 });
    expect(st.port.get("SELECT payload_json FROM outbox")).toEqual({ payload_json: '{"task":"t1"}' });
  });

  it("R-04: тот же ключ с другим намерением — явный отказ dedupe_conflict, прежняя строка цела", () => {
    put();
    const cases: [string, Partial<OutboxIntent>][] = [
      ["класс эффекта", { id: "o2", effectClass: "read" }],
      ["вид", { id: "o2", kind: "send" }],
      ["содержимое", { id: "o2", payload: { task: "other" } }],
      ["узел назначения", { id: "o2", targetNodeId: "n9" }],
    ];
    for (const [, over] of cases) {
      const r = uow.run((tx) => enqueue(tx, intent(over)));
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      expect(!r.ok && r.error.reason).toBe("dedupe_conflict");
    }
    expect(st.port.get("SELECT id, kind, effect_class, payload_json, target_node_id FROM outbox")).toEqual({
      id: "o1", kind: "spawn", effect_class: "mutating", payload_json: '{"task":"t1"}', target_node_id: null,
    });
  });

  it("R-04: то же намерение с другим id, временем и correlation по-прежнему duplicate", () => {
    put();
    expect(put({ id: "o3", createdAt: 999, correlationId: "c9" })).toEqual({ ok: true, value: { id: "o1", duplicate: true } });
  });

  it("новая строка: pending, attempts 0, next_at = createdAt по умолчанию, поля намерения сохранены", () => {
    put({ targetNodeId: "n2", causationId: "k1" });
    expect(
      st.port.get("SELECT kind, target_node_id, effect_class, state, attempts, next_at, correlation_id, causation_id, created_at, updated_at, created_by, completed_at FROM outbox"),
    ).toEqual({
      kind: "spawn", target_node_id: "n2", effect_class: "mutating", state: "pending", attempts: 0, next_at: 100,
      correlation_id: "c1", causation_id: "k1", created_at: 100, updated_at: 100, created_by: "orchestration", completed_at: null,
    });
  });

  it("(2) исключение между записью домена и enqueue откатывает обе записи (A21 на уровне хранения)", () => {
    expect(() =>
      uow.run((tx) => {
        tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
        enqueue(tx, intent());
        throw new Error("сбой после enqueue");
      }),
    ).toThrow("сбой после enqueue");
    expect(st.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 0 });
    expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "P", rev: 1 });
  });

  it("успешная единица фиксирует домен и намерение вместе", () => {
    const r = uow.run((tx) => {
      tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
      return enqueue(tx, intent());
    });
    expect(r.ok).toBe(true);
    expect(st.port.get("SELECT name FROM project")).toEqual({ name: "Q" });
    expect(states()).toEqual([{ id: "o1", state: "pending", attempts: 0 }]);
  });

  it("(6) класс эффекта вне read|idempotent|mutating отвергается, строк 0", () => {
    for (const bad of ["write", "", "MUTATING"]) {
      const r = uow.run((tx) => enqueue(tx, intent({ effectClass: bad as never })));
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      expect(!r.ok && r.error.reason).toBe("effect_class_invalid");
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 0 });
  });

  it.each([
    ["id_required", { id: " " }],
    ["kind_required", { kind: "" }],
    ["dedupe_key_required", { dedupeKey: "" }],
    ["created_by_required", { createdBy: "" }],
    ["payload_not_canonical", { payload: undefined as never }],
    ["payload_not_canonical", { payload: new Date(0) as never }],
    ["created_at_invalid", { createdAt: 1.5 }],
  ])("%s: отказ, строк 0", (reason, over) => {
    const r = uow.run((tx) => enqueue(tx, intent(over)));
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe(reason);
    expect(st.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 0 });
  });

  it("безопасный режим: запись отказывает safe_mode, строк 0", () => {
    mode = "db_rollback_detected";
    const r = uow.run((tx) => enqueue(tx, intent()));
    expect(!r.ok && r.error.code).toBe("safe_mode");
    expect(st.port.get("SELECT COUNT(*) AS n FROM outbox")).toEqual({ n: 0 });
  });
});

describe("claim", () => {
  it("(3) pending→inflight, attempts 0→1; повторный claim строку не отдаёт", () => {
    put();
    const first = outbox.claim(100, 10);
    expect(first.ok && first.value.map((r) => [r.id, r.state, r.attempts])).toEqual([["o1", "inflight", 1]]);
    expect(states()).toEqual([{ id: "o1", state: "inflight", attempts: 1 }]);
    const second = outbox.claim(100, 10);
    expect(second).toEqual({ ok: true, value: [] });
    expect(states()).toEqual([{ id: "o1", state: "inflight", attempts: 1 }]);
  });

  it("(3) гонка: строку между выборкой и обновлением забрал другой писатель — выдаёт её только ему, attempts не растёт второй раз", () => {
    put();
    put({ id: "o2", dedupeKey: "d2" });
    let stolen = false;
    // Перехват порта: перед первым обновлением claim конкурент переводит o1 в inflight (attempts 1) — как другой писатель.
    const racing = {
      ...st.port,
      get: st.port.get.bind(st.port),
      all: st.port.all.bind(st.port),
      transaction: st.port.transaction.bind(st.port),
      run(sql: string, params?: readonly (string | number | null)[]) {
        if (!stolen && sql.startsWith("UPDATE outbox SET state = 'inflight'")) {
          stolen = true;
          st.port.run("UPDATE outbox SET state = 'inflight', attempts = 1 WHERE id = 'o1'");
        }
        return st.port.run(sql, params);
      },
    };
    const loser = createOutboxRepository(createUnitOfWork(racing, () => null)).claim(100, 10);
    expect(stolen).toBe(true);
    expect(loser.ok && loser.value.map((x) => x.id)).toEqual(["o2"]);
    expect(states()).toEqual([{ id: "o1", state: "inflight", attempts: 1 }, { id: "o2", state: "inflight", attempts: 1 }]);
  });

  it("после выбора обычной строки claim не читает счётчик архива для оставшейся уборки", () => {
    put();
    put({ id: "o2", kind: "thread.archive", effectClass: "idempotent", dedupeKey: "pipeline:tidy:delivery:th1" });
    const keys: unknown[] = [];
    const get = st.port.get.bind(st.port);
    st.port.get = (sql, params) => {
      if (sql === "SELECT value FROM meta WHERE key = ?") keys.push(params?.[0]);
      return get(sql, params);
    };
    expect(outbox.claim(100, 1)).toMatchObject({ ok: true, value: [{ id: "o1" }] });
    expect(keys).toEqual([]);
    expect(states()).toEqual([{ id: "o1", state: "inflight", attempts: 1 }, { id: "o2", state: "pending", attempts: 0 }]);
    expect(outbox.claim(100, 1)).toMatchObject({ ok: true, value: [{ id: "o2" }] });
    expect(keys).toEqual(["pipeline:tidy:archives"]);
  });

  it("берёт только due (next_at ≤ now), по порядку next_at, затем id, не больше limit", () => {
    put({ id: "a", dedupeKey: "a", nextAt: 300 });
    put({ id: "b", dedupeKey: "b", nextAt: 100 });
    put({ id: "c", dedupeKey: "c", nextAt: 200 });
    put({ id: "d", dedupeKey: "d", nextAt: 100 });
    expect(outbox.claim(50, 10)).toEqual({ ok: true, value: [] });
    const r = outbox.claim(250, 2);
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["b", "d"]);
    const rest = outbox.claim(250, 10);
    expect(rest.ok && rest.value.map((x) => x.id)).toEqual(["c"]);
  });

  it("удержанные строки не выдаются, не меняются и не занимают места в пределе (P3D-01c)", () => {
    for (let n = 0; n < 25; n += 1) put({ id: `s${String(n).padStart(2, "0")}`, dedupeKey: `s${n}`, nextAt: 100 });
    put({ id: "stop", kind: "thread.stop", effectClass: "idempotent", dedupeKey: "attempt.stop:x", nextAt: 200 });
    const seen: string[] = [];
    const r = outbox.claim(300, 20, (row) => (seen.push(row.kind), row.kind === "spawn"));
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["stop"]);
    expect(seen).toHaveLength(26);
    expect(states().filter((s) => s.state === "pending" && s.attempts === 0)).toHaveLength(25);
    expect(states().find((s) => s.id === "stop")).toEqual({ id: "stop", state: "inflight", attempts: 1 });
  });

  it("с условием удержания предел и порядок те же среди неудержанных", () => {
    put({ id: "a", dedupeKey: "a", nextAt: 100 });
    put({ id: "held", dedupeKey: "held", nextAt: 110 });
    put({ id: "b", dedupeKey: "b", nextAt: 120 });
    put({ id: "c", dedupeKey: "c", nextAt: 130 });
    const r = outbox.claim(300, 2, (row) => row.dedupeKey === "held");
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["a", "b"]);
    expect(states().map((s) => s.state)).toEqual(["inflight", "inflight", "pending", "pending"]);
  });

  it("с условием удержания строка со сроком в будущем не выдаётся (P3D-01c)", () => {
    put({ id: "later", dedupeKey: "later", nextAt: 301 });
    put({ id: "now", dedupeKey: "now", nextAt: 300 });
    const r = outbox.claim(300, 10, () => false);
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["now"]);
    expect(states().find((s) => s.id === "later")).toEqual({ id: "later", state: "pending", attempts: 0 });
  });

  it.each([["без условия", undefined], ["с условием удержания", () => false]])("строка с нечитаемым payload_json %s остаётся pending и места в пределе не занимает", (_label, held) => {
    put({ id: "a-bad", dedupeKey: "bad" });
    put({ id: "b", dedupeKey: "b" });
    st.port.run("UPDATE outbox SET payload_json = 'не json' WHERE id = 'a-bad'");
    const r = outbox.claim(100, 1, held);
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["b"]);
    expect(states()).toEqual([{ id: "a-bad", state: "pending", attempts: 0 }, { id: "b", state: "inflight", attempts: 1 }]);
  });

  it("limit 0 и отрицательный — пусто; нецелый — отказ", () => {
    put();
    expect(outbox.claim(100, 0)).toEqual({ ok: true, value: [] });
    const bad = outbox.claim(100, 1.5);
    expect(!bad.ok && bad.error.code).toBe("invalid_argument");
    expect(states()).toEqual([{ id: "o1", state: "pending", attempts: 0 }]);
  });

  it("выданная строка несёт payload, kind, effectClass, targetNodeId", () => {
    put({ targetNodeId: "n2", effectClass: "idempotent" });
    const r = outbox.claim(100, 1);
    expect(r.ok && r.value[0]).toMatchObject({
      id: "o1", kind: "spawn", effectClass: "idempotent", targetNodeId: "n2", payload: { task: "t1" }, dedupeKey: "spawn:t1:1", state: "inflight",
    });
  });

  it("в безопасном режиме claim отказывает safe_mode, состояние не меняется", () => {
    put();
    mode = "key_missing";
    const r = outbox.claim(100, 1);
    expect(!r.ok && r.error.code).toBe("safe_mode");
    expect(states()).toEqual([{ id: "o1", state: "pending", attempts: 0 }]);
  });
});

describe("markDone / markFailed / markUnknown", () => {
  const claimed = () => {
    put();
    expect(outbox.claim(100, 1).ok).toBe(true);
  };

  it("inflight→done: completed_at и updated_at = now, last_error не задан", () => {
    claimed();
    expect(outbox.markDone("o1", { now: 200 })).toEqual({ ok: true, value: undefined });
    expect(st.port.get("SELECT state, completed_at, updated_at, last_error FROM outbox")).toEqual({
      state: "done", completed_at: 200, updated_at: 200, last_error: null,
    });
  });

  it("inflight→failed: last_error и completed_at сохраняются", () => {
    claimed();
    expect(outbox.markFailed("o1", { now: 200, error: "модель недоступна" }).ok).toBe(true);
    expect(st.port.get("SELECT state, completed_at, last_error FROM outbox")).toEqual({ state: "failed", completed_at: 200, last_error: "модель недоступна" });
  });

  it("inflight→unknown: completed_at пуст, причина в last_error", () => {
    claimed();
    expect(outbox.markUnknown("o1", { now: 200, error: "таймаут" }).ok).toBe(true);
    expect(st.port.get("SELECT state, completed_at, last_error FROM outbox")).toEqual({ state: "unknown", completed_at: null, last_error: "таймаут" });
  });

  it("негативное: markDone для unknown без результата сверки отклоняется reconciliation_required", () => {
    claimed();
    outbox.markUnknown("o1", { now: 150, error: "обрыв" });
    const r = outbox.markDone("o1", { now: 200 });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe("reconciliation_required");
    const f = outbox.markFailed("o1", { now: 200, error: "x" });
    expect(!f.ok && f.error.reason).toBe("reconciliation_required");
    expect(st.port.get("SELECT state FROM outbox")).toEqual({ state: "unknown" });
  });

  it("unknown→done и unknown→failed допустимы с явным результатом сверки; он сохраняется в last_error", () => {
    claimed();
    outbox.markUnknown("o1", { now: 150, error: "обрыв" });
    expect(outbox.markDone("o1", { now: 200, reconciliation: "найден тред thr_9" }).ok).toBe(true);
    expect(st.port.get("SELECT state, completed_at, last_error FROM outbox")).toEqual({ state: "done", completed_at: 200, last_error: "найден тред thr_9" });
    put({ id: "o2", dedupeKey: "d2" });
    outbox.claim(100, 1);
    outbox.markUnknown("o2", { now: 150, error: "обрыв" });
    expect(outbox.markFailed("o2", { now: 210, error: "не найден дважды", reconciliation: "absent_confirmed" }).ok).toBe(true);
    expect(st.port.get("SELECT state FROM outbox WHERE id = 'o2'")).toEqual({ state: "failed" });
  });

  it("пустая сверка (пробелы) не считается результатом", () => {
    claimed();
    outbox.markUnknown("o1", { now: 150, error: "обрыв" });
    const r = outbox.markDone("o1", { now: 200, reconciliation: "  " });
    expect(!r.ok && r.error.reason).toBe("reconciliation_required");
  });

  it.each([
    ["markDone", "pending"], ["markFailed", "pending"], ["markUnknown", "pending"],
    ["markDone", "done"], ["markFailed", "failed"], ["markUnknown", "done"], ["markDone", "cancelled"], ["markUnknown", "unknown"],
  ] as const)("%s из %s отклоняется illegal_transition, состояние прежнее", (op, from) => {
    raw("r1", from, "mutating");
    const r = outbox[op]("r1", { now: 200, error: "e" });
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe("illegal_transition");
    expect(st.port.get("SELECT state, completed_at FROM outbox")).toEqual({ state: from, completed_at: null });
  });

  it("R-02: markUnknown принимает только mutating: read и idempotent в inflight отклоняются effect_class_mismatch", () => {
    for (const cls of ["read", "idempotent"]) {
      raw(`x-${cls}`, "inflight", cls);
      const r = outbox.markUnknown(`x-${cls}`, { now: 200, error: "таймаут" });
      expect(!r.ok && r.error.code).toBe("invalid_argument");
      expect(!r.ok && r.error.reason).toBe("effect_class_mismatch");
    }
    expect(states().map((x) => x.state)).toEqual(["inflight", "inflight"]);
    raw("x-m", "inflight", "mutating");
    expect(outbox.markUnknown("x-m", { now: 200, error: "таймаут" }).ok).toBe(true);
  });

  it("неизвестная строка: not_found", () => {
    const r = outbox.markDone("nope", { now: 1 });
    expect(!r.ok && r.error.reason).toBe("not_found");
  });

  it("markFailed и markUnknown без текста ошибки отклоняются error_required", () => {
    claimed();
    const f = outbox.markFailed("o1", { now: 200 });
    expect(!f.ok && f.error.reason).toBe("error_required");
    const u = outbox.markUnknown("o1", { now: 200 });
    expect(!u.ok && u.error.reason).toBe("error_required");
    expect(st.port.get("SELECT state FROM outbox")).toEqual({ state: "inflight" });
  });
});

describe("recoverOnStart", () => {
  it("(4) inflight mutating → unknown; inflight read и idempotent → pending; по 3 строки каждого вида; прочее не тронуто", () => {
    for (const n of [1, 2, 3]) {
      raw(`m${n}`, "inflight", "mutating", 1);
      raw(`r${n}`, "inflight", "read", 2);
      raw(`i${n}`, "inflight", "idempotent", 3);
    }
    raw("pm", "pending", "mutating");
    raw("dm", "done", "mutating", 1);
    raw("um", "unknown", "mutating", 1);
    const r = outbox.recoverOnStart(500);
    expect(r).toEqual({ ok: true, value: { toUnknown: 3, toPending: 6 } });
    expect(states()).toEqual([
      { id: "dm", state: "done", attempts: 1 },
      { id: "i1", state: "pending", attempts: 3 }, { id: "i2", state: "pending", attempts: 3 }, { id: "i3", state: "pending", attempts: 3 },
      { id: "m1", state: "unknown", attempts: 1 }, { id: "m2", state: "unknown", attempts: 1 }, { id: "m3", state: "unknown", attempts: 1 },
      { id: "pm", state: "pending", attempts: 0 },
      { id: "r1", state: "pending", attempts: 2 }, { id: "r2", state: "pending", attempts: 2 }, { id: "r3", state: "pending", attempts: 2 },
      { id: "um", state: "unknown", attempts: 1 },
    ]);
  });

  it("возвращённые в pending становятся due сразу (next_at = now); unknown получает причину, updated_at = now", () => {
    raw("m1", "inflight", "mutating", 1);
    raw("r1", "inflight", "read", 1);
    outbox.recoverOnStart(500);
    expect(st.port.get("SELECT next_at, updated_at, last_error FROM outbox WHERE id = 'r1'")).toEqual({ next_at: 500, updated_at: 500, last_error: null });
    expect(st.port.get("SELECT next_at, updated_at, last_error FROM outbox WHERE id = 'm1'")).toEqual({ next_at: 0, updated_at: 500, last_error: "recovered_on_start" });
  });

  it("пустая очередь: нули; повтор после восстановления ничего не меняет", () => {
    expect(outbox.recoverOnStart(1)).toEqual({ ok: true, value: { toUnknown: 0, toPending: 0 } });
    raw("m1", "inflight", "mutating", 1);
    outbox.recoverOnStart(1);
    expect(outbox.recoverOnStart(2)).toEqual({ ok: true, value: { toUnknown: 0, toPending: 0 } });
  });
});

describe("quarantineOutbox", () => {
  it("все нетерминальные pending|inflight mutating → unknown; прочие классы и состояния не тронуты", () => {
    raw("pm", "pending", "mutating");
    raw("im", "inflight", "mutating", 1);
    raw("pr", "pending", "read");
    raw("ir", "inflight", "read", 1);
    raw("pi", "pending", "idempotent");
    raw("ii", "inflight", "idempotent", 1);
    raw("dm", "done", "mutating", 1);
    raw("fm", "failed", "mutating", 1);
    raw("cm", "cancelled", "mutating");
    raw("um", "unknown", "mutating", 1);
    expect(uow.run((tx) => quarantineOutbox(tx))).toEqual({ ok: true, value: undefined });
    expect(states()).toEqual([
      { id: "cm", state: "cancelled", attempts: 0 }, { id: "dm", state: "done", attempts: 1 }, { id: "fm", state: "failed", attempts: 1 },
      { id: "ii", state: "inflight", attempts: 1 }, { id: "im", state: "unknown", attempts: 1 }, { id: "ir", state: "inflight", attempts: 1 },
      { id: "pi", state: "pending", attempts: 0 }, { id: "pm", state: "unknown", attempts: 0 }, { id: "pr", state: "pending", attempts: 0 },
      { id: "um", state: "unknown", attempts: 1 },
    ]);
    expect(st.port.get("SELECT last_error, updated_at, completed_at FROM outbox WHERE id = 'pm'")).toEqual({ last_error: "quarantine", updated_at: 1, completed_at: null });
  });

  it("порядок хука ADR-0002 §5: перевод в unknown в единице работы ДО включения запрета, затем запись отказывает safe_mode", () => {
    raw("pm", "pending", "mutating");
    raw("im", "inflight", "mutating", 1);
    expect(uow.run((tx) => quarantineOutbox(tx))).toEqual({ ok: true, value: undefined });
    mode = "db_rollback_detected";
    const refused = uow.run((tx) => enqueue(tx, intent({ id: "late", dedupeKey: "late" })));
    expect(!refused.ok && refused.error.code).toBe("safe_mode");
    expect(!refused.ok && refused.error.reason).toBe("db_rollback_detected");
    expect(states()).toEqual([{ id: "im", state: "unknown", attempts: 1 }, { id: "pm", state: "unknown", attempts: 0 }]);
  });

  it("откат единицы возвращает строки: исключение после quarantineOutbox откатывает перевод", () => {
    raw("pm", "pending", "mutating");
    expect(() =>
      uow.run((tx) => {
        quarantineOutbox(tx);
        throw new Error("сбой хука");
      }),
    ).toThrow("сбой хука");
    expect(states()).toEqual([{ id: "pm", state: "pending", attempts: 0 }]);
  });
});

describe("readQueue (диагностика очереди, P3D-01c)", () => {
  it("ждущие по возрастанию id с видом, ключом и телом; число неопределённых; прочие состояния не входят", () => {
    put({ id: "b", dedupeKey: "kb" });
    put({ id: "a", dedupeKey: "ka", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th" } });
    raw("u1", "unknown", "mutating");
    raw("u2", "unknown", "mutating");
    raw("d1", "done", "mutating");
    raw("i1", "inflight", "mutating");
    const queue = uow.read((rd) => readQueue(rd));
    expect(queue.pending).toEqual([
      { id: "a", kind: "thread.stop", dedupeKey: "ka", payload: { threadId: "th" }, effectClass: "idempotent", attempts: 0 },
      { id: "b", kind: "spawn", dedupeKey: "kb", payload: { task: "t1" }, effectClass: "mutating", attempts: 0 },
    ]);
    expect(queue.unknown).toBe(2);
  });

  it("строка с нечитаемым payload_json не роняет чтение: её нет в pending, она названа в unreadable", () => {
    put({ id: "a", dedupeKey: "ka" });
    put({ id: "b", dedupeKey: "kb" });
    st.port.run("UPDATE outbox SET payload_json = '{' WHERE id = 'a'");
    const queue = uow.read((rd) => readQueue(rd));
    expect(queue.pending).toEqual([
      { id: "b", kind: "spawn", dedupeKey: "kb", payload: { task: "t1" }, effectClass: "mutating", attempts: 0 },
    ]);
    expect(queue.unreadable).toEqual(["a"]);
  });
});

describe("request_stop (P3D-05b, D810): обязательство остановки не выдаётся", () => {
  it.each([["без условия", undefined], ["с условием удержания", () => false]])("%s строка остаётся pending и места в пределе не занимает", (_label, held) => {
    put({ id: "a-parent", dedupeKey: "request_stop:t", kind: "request_stop", effectClass: "idempotent" });
    put({ id: "b", dedupeKey: "b" });
    const r = outbox.claim(100, 1, held);
    expect(r.ok && r.value.map((x) => x.id)).toEqual(["b"]);
    expect(states()).toEqual([{ id: "a-parent", state: "pending", attempts: 0 }, { id: "b", state: "inflight", attempts: 1 }]);
  });
});
