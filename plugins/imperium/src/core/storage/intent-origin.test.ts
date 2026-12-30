// P3D-05c: запись и чтение происхождения намерения. Проверки (1), (4), (5), (6) карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { originOf, type IntentOrigin } from "./intent-origin.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { enqueue, type OutboxIntent } from "./outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const intent = (id: string, origin?: IntentOrigin, over: Partial<OutboxIntent> = {}): OutboxIntent => ({
  id, kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th" }, dedupeKey: `key:${id}`, createdAt: 100, createdBy: "who",
  ...(origin === undefined ? {} : { origin }), ...over,
});
const put = (value: OutboxIntent) => uow.run((tx) => enqueue(tx, value));
const read = (id: string) => uow.read((rd) => originOf(rd, id));
const rows = (table: string) => st.port.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
const stored = () => st.port.all("SELECT outbox_id, origin_kind, subject_kind, subject_id, command_id, parent_outbox_id, step, node_id, created_at, updated_at, created_by FROM outbox_origin ORDER BY outbox_id");

const COMMAND: IntentOrigin = { kind: "command", nodeId: "n1", subjectKind: "agent", subjectId: "attempt:at1", commandId: "c1" };
const child = (parentOutboxId: string): IntentOrigin => ({ kind: "derived", nodeId: "n1", parentOutboxId });
const INTERNAL: IntentOrigin = { kind: "internal", nodeId: "n1", step: "spawn" };
const NONE = { subject_kind: null, subject_id: null, command_id: null, parent_outbox_id: null, step: null, node_id: "n1", created_at: 100, updated_at: 100, created_by: "who" };

describe("запись", () => {
  it("каждый вид — своя строка; намерение без origin строки не даёт", () => {
    put(intent("o1", COMMAND));
    put(intent("o2", child("o1")));
    put(intent("o3", INTERNAL));
    put(intent("o4"));
    expect(stored()).toEqual([
      { ...NONE, outbox_id: "o1", origin_kind: "command", subject_kind: "agent", subject_id: "attempt:at1", command_id: "c1" },
      { ...NONE, outbox_id: "o2", origin_kind: "derived", parent_outbox_id: "o1" },
      { ...NONE, outbox_id: "o3", origin_kind: "internal", step: "spawn" },
    ]);
  });

  it("(4) повтор ключа дедупликации с иным происхождением: строк +0, прежнее на месте", () => {
    put(intent("o1", COMMAND));
    expect(put(intent("o9", INTERNAL, { dedupeKey: "key:o1" }))).toEqual({ ok: true, value: { id: "o1", duplicate: true } });
    expect([rows("outbox"), rows("outbox_origin")]).toEqual([1, 1]);
    expect(read("o1")).toEqual({ subject_kind: "agent", subject_id: "attempt:at1", command_id: "c1" });
  });

  it("(5) сбой вставки происхождения — строки намерения нет", () => {
    st.port.run("CREATE TRIGGER no_origin BEFORE INSERT ON outbox_origin BEGIN SELECT RAISE(ABORT, 'сбой'); END");
    expect(put(intent("o1", COMMAND)).ok).toBe(false);
    expect([rows("outbox"), rows("outbox_origin")]).toEqual([0, 0]);
  });
});

describe("(6) чтение", () => {
  it("намерение без строки происхождения — unknown; internal — с шагом", () => {
    put(intent("o1"));
    put(intent("o2", INTERNAL));
    expect([read("o1"), read("нет"), read("o2")]).toEqual(["unknown", "unknown", { step: "spawn" }]);
  });

  it("(1) цепочка o3 → o2 → o1 читается субъектом корня", () => {
    put(intent("o1", COMMAND));
    put(intent("o2", child("o1")));
    put(intent("o3", child("o2")));
    expect(read("o3")).toEqual({ subject_kind: "agent", subject_id: "attempt:at1", command_id: "c1" });
  });

  it("derived с внутренним корнем — internal корня", () => {
    put(intent("o1", INTERNAL));
    put(intent("o2", child("o1")));
    expect(read("o2")).toEqual({ step: "spawn" });
  });

  it("родителя нет в outbox_origin — ambiguous (и удалён, и никогда не было)", () => {
    put(intent("o1", COMMAND));
    put(intent("o2", child("o1")));
    put(intent("o3", child("прежняя строка")));
    st.port.run("DELETE FROM outbox_origin WHERE outbox_id = 'o1'");
    expect([read("o2"), read("o3")]).toEqual(["ambiguous", "ambiguous"]);
  });

  it("цикл — ambiguous", () => {
    put(intent("o1", child("o2")));
    put(intent("o2", child("o1")));
    put(intent("o3", child("o3")));
    expect([read("o1"), read("o3")]).toEqual(["ambiguous", "ambiguous"]);
  });

  it("не глубже восьми шагов: восьмой читается, девятый — ambiguous", () => {
    put(intent("c0", COMMAND));
    for (let n = 1; n <= 9; n += 1) put(intent(`c${n}`, child(`c${n - 1}`)));
    expect(read("c8")).toEqual({ subject_kind: "agent", subject_id: "attempt:at1", command_id: "c1" });
    expect(read("c9")).toBe("ambiguous");
  });
});
