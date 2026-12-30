import { appendEvent } from "../src/core/storage/journal.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { validEvidenceInput } from "./support/quality-evidence.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { evidenceComplete, writeCriterionChange, type EvidenceRecord } from "../src/core/quality/index.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

const unit = () => createUnitOfWork(st.port, () => null);
const input = (id: string) => ({
  task_id: "task-1", actor: { id: "qa" }, taskAuthor: { id: "dev" },
  event: { id, originNodeId: "n1", receivedTs: 10, sourceTs: 9, correlationId: "cmd" },
});
const add = (id: string, text = "boots once") => ({
  ...input(id), change: { op: "add", criterion: { id: "check", task_id: "task-1", mandatory: true, text } },
} as const);
const remove = (version: number) => ({
  ...input("delete-" + version), change: { op: "remove", id: "check" },
  decision: { id: version === 1 ? "vote" : "vote2", criterion_id: "check", criterion_version: version, action: "remove" },
} as const);
const deleted = () => {
  expect(writeCriterionChange(unit(), add("first"))).toMatchObject({ ok: true, value: { criteria: [{ version: 1 }] } });
  expect(writeCriterionChange(unit(), remove(1)).ok).toBe(true);
};
const events = () => st.port.all("SELECT id FROM event ORDER BY origin_seq");
it.each(["boots once", "recovers"])("T637-01: %s не наследует pass и vote", (text) => {
  deleted();
  const next = writeCriterionChange(unit(), add("again", text));
  expect(next).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
  if (!next.ok) throw new Error(next.error.message);
  expect(evidenceComplete({ task_id: "task-1", candidate_sha: "abc1234", criteria: next.value.criteria,
    evidence: [{ record: validEvidenceInput() as EvidenceRecord,
      covers: [{ criterion_id: "check", criterion_version: 1, criterion_text: "boots once" }] }] })).toBe(false);
  expect(writeCriterionChange(unit(), remove(1))).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
  expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 2 }]);
  expect(events()).toEqual([{ id: "first" }, { id: "delete-1" }, { id: "again" }]);
  expect(writeCriterionChange(unit(), remove(2)).ok).toBe(true);
  expect(writeCriterionChange(unit(), add("third"))).toMatchObject({ ok: true, value: { criteria: [{ version: 3 }] } });
});

it("два писателя по одному снимку — одна v2", () => {
  deleted();
  const a = unit(), b = unit();
  expect(writeCriterionChange(a, add("a"))).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
  expect(writeCriterionChange(b, add("b"))).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(events()).toEqual([{ id: "first" }, { id: "delete-1" }, { id: "a" }]);
});

it("отказ commit откатывает обе вставки, повтор получает v2", () => {
  deleted();
  const fail = createUnitOfWork({ ...st.port, transaction: (fn) => st.port.transaction(() => {
    fn();
    throw new Error("commit failed");
  }) }, () => null);
  expect(() => writeCriterionChange(fail, add("retry"))).toThrow("commit failed");
  expect(st.port.all("SELECT version FROM criterion")).toEqual([]);
  expect(events()).toEqual([{ id: "first" }, { id: "delete-1" }]);
  expect(writeCriterionChange(unit(), add("retry"))).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
});

it("чужая задача отклонена, конфликт события откатывает правку", () => {
  expect(writeCriterionChange(unit(), { ...add("wrong"), task_id: "other" }).ok).toBe(false);
  expect(writeCriterionChange(unit(), add("first")).ok).toBe(true);
  const edit = { ...input("first"), change: { op: "edit", id: "check", text: "recovers" } } as const;
  expect(writeCriterionChange(unit(), edit).ok).toBe(false);
  expect(st.port.all("SELECT version,text FROM criterion")).toEqual([{ version: 1, text: "boots once" }]);
  expect(writeCriterionChange(unit(), { ...edit, ...input("second") }).ok).toBe(true);
  expect(st.port.all("SELECT version,text FROM criterion")).toEqual([{ version: 2, text: "recovers" }]);
});

it("редактирование сохраняет вид обязательства", () => {
  const create = add("first");
  const criterion = { ...create.change.criterion, obligation_kind: "К" } as const;
  expect(writeCriterionChange(unit(), { ...create, change: { op: "add", criterion } }).ok).toBe(true);
  expect(writeCriterionChange(unit(), { ...input("edit"), change: { op: "edit", id: "check", text: "recovers" } }))
    .toMatchObject({ ok: true, value: { criteria: [{ version: 2, obligation_kind: "К" }] } });
});

it("пропавшая активная запись без события удаления не сбрасывает номер", () => {
  expect(writeCriterionChange(unit(), add("first")).ok).toBe(true);
  st.port.run("DELETE FROM criterion WHERE id='check'");
  expect(writeCriterionChange(unit(), add("again"))).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  expect(events()).toEqual([{ id: "first" }]);
});

it("пустой идентификатор решения не портит журнал создания", () => {
  const request = { ...add("first"), decision: { ...remove(1).decision, id: "" } };
  expect(writeCriterionChange(unit(), request).ok).toBe(false);
  expect(events()).toEqual([]);
});

it("T707-01: повтор удаления v1 вместо v2 блокирует выдачу номера и прежнее решение", () => {
  deleted();
  expect(writeCriterionChange(unit(), add("two")).ok).toBe(true);
  const payload = st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE id='delete-1'")!;
  expect(unit().run(tx => {
    tx.run("DELETE FROM criterion WHERE id='check'");
    appendEvent(tx, { ...input("bad").event, confidence: "observed", actor: { kind: "identity", id: "qa" },
      action: "criterion.remove", result: "ok", entityRefs: [{ type: "criterion", id: "check", rev: 1 }],
      payload: JSON.parse(payload.payload_json) });
  }).ok).toBe(true);
  expect(writeCriterionChange(unit(), add("again"))).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  expect(writeCriterionChange(unit(), remove(2)).ok).toBe(false);
  expect(st.port.all("SELECT version FROM criterion")).toEqual([]);
  expect(events()).toHaveLength(4);
});

it("lock: второй писатель не может вклиниться между чтением и первой записью", () => {
  deleted();
  let locked = false;
  let competing = false;
  const port = st.port;
  const guarded = createUnitOfWork({
    ...port,
    run(sql, params) {
      const result = port.run(sql, params);
      locked = true;
      return result;
    },
    all<T>(sql: string, params?: readonly (string | number | null)[]) {
      const rows = port.all<T>(sql, params);
      if (!locked && !competing) {
        competing = true;
        writeCriterionChange(unit(), add("second"));
      }
      return rows;
    },
  }, () => null);
  expect(writeCriterionChange(guarded, add("first-after-delete"))).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
  expect(writeCriterionChange(unit(), add("second"))).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(events()).toEqual([{ id: "first" }, { id: "delete-1" }, { id: "first-after-delete" }]);
});

it("самозванец writeCriterionChange.input", () => {
  expect(writeCriterionChange(unit(), Object.assign(() => undefined, add("bad"))).ok).toBe(false);
  expect(events()).toEqual([]);
});
it("самозванец writeCriterionChange.unit", () => {
  let result;
  try { result = writeCriterionChange(null as never, add("bad")); } catch { result = "исключение"; }
  expect(result).toMatchObject({ ok: false });
});

it("снимок с активной версией ниже события создания отклоняется", () => {
  expect(writeCriterionChange(unit(), add("first")).ok).toBe(true);
  for (const id of ["second", "third", "fourth"]) {
    expect(writeCriterionChange(unit(), { ...input(id), change: { op: "edit", id: "check", text: id } }).ok).toBe(true);
  }
  expect(writeCriterionChange(unit(), remove(4)).ok).toBe(true);
  expect(writeCriterionChange(unit(), add("next")).ok).toBe(true);
  st.port.run("UPDATE criterion SET version=3 WHERE id='check'");
  expect(writeCriterionChange(unit(), remove(3))).toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
});

it("T707-01: откат активной версии после edit не позволяет повторить номер", () => {
  expect(writeCriterionChange(unit(), add("first")).ok).toBe(true);
  const edit = { op: "edit", id: "check", text: "recovers" } as const;
  expect(writeCriterionChange(unit(), { ...input("edit"), change: edit }).ok).toBe(true);
  st.port.run("UPDATE criterion SET version=1 WHERE id='check'");
  expect(writeCriterionChange(unit(), { ...input("again"), change: edit }))
    .toMatchObject({ ok: false, error: { code: "snapshot_unavailable" } });
  expect(events()).toEqual([{ id: "first" }, { id: "edit" }]);
});

const ship = (id: string) => ({ ...input(id), task_id: "ship" });
const create = (id: string) => ({ ...ship(id), change: { ...add(id).change, criterion: { ...add(id).change.criterion, task_id: "ship" } } });
const vote = (id: string, version: number) => ({ ...remove(version), ...ship(id) });
function prepareV2() {
  for (const command of [create("one"), vote("remove-one", 1), create("two")]) expect(writeCriterionChange(unit(), command).ok).toBe(true);
}
const unavailable = { ok: false, error: { code: "snapshot_unavailable" } };
it("N01 W", () => {
  const valid = create("first");
  const { event, ...rest } = valid;
  for (const bad of [null, undefined, Object.assign(() => 1, valid), 7, rest, Object.assign(Object.create({ event }), rest)]) {
    expect(writeCriterionChange(unit(), bad as never)).toMatchObject(unavailable);
  }
});
it("N02 W", () => {
  let calls = 0;
  for (const flip of [true, false]) {
    const bad = Object.defineProperty(create("first"), "event", { get() {
      calls++;
      if (flip) return input(String(calls)).event;
      throw new TypeError("event");
    } });
    expect(writeCriterionChange(unit(), bad)).toMatchObject(unavailable);
  }
  expect(calls).toBe(0);
});
it("N03 W", () => {
  const valid = create("first");
  const revoked = Proxy.revocable(valid, {});
  revoked.revoke();
  const trap = (): never => { throw new TypeError("trap"); };
  for (const bad of [revoked.proxy, new Proxy(valid, { getOwnPropertyDescriptor: trap }), new Proxy(valid, { getPrototypeOf: trap })]) {
    expect(writeCriterionChange(unit(), bad)).toMatchObject(unavailable);
  }
});
it("N14 решение с геттером до транзакции", () => {
  prepareV2();
  let reads = 0, runs = 0;
  const u = unit();
  const command = vote("old-vote", 1);
  Object.defineProperty(command.decision, "criterion_version", { get: () => ++reads });
  const result = writeCriterionChange({ ...u, run(fn) { runs++; return u.run(fn); } }, command);
  expect(result).toMatchObject(unavailable);
  expect([reads, runs]).toEqual([0, 0]);
  expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 2 }]);
  expect(st.port.all("SELECT id FROM event WHERE id='old-vote'")).toEqual([]);
});
it("N14 первое значение версии решения", () => {
  prepareV2();
  let reads = 0;
  const command = vote("old-vote", 1);
  const decision = new Proxy(command.decision, {
    get: (t, k) => k === "criterion_version" ? 2 : Reflect.get(t, k),
    getOwnPropertyDescriptor(t, k) {
      const field = Object.getOwnPropertyDescriptor(t, k);
      return k === "criterion_version" ? { ...field, value: ++reads } : field;
    },
  });
  expect(writeCriterionChange(unit(), { ...command, decision })).toMatchObject({ ok: false, error: { code: "criterion_removal_requires_decision" } });
  expect(reads).toBe(1);
  expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 2 }]);
  expect(st.port.all("SELECT id FROM event WHERE id='old-vote'")).toEqual([]);
});
it("N14 после входа в транзакцию используется копия", () => {
  prepareV2();
  const command = vote("confirmed", 2);
  const u = unit();
  expect(writeCriterionChange({ ...u, run(fn) {
    Object.assign(command.change, { id: "other" });
    Object.assign(command.actor, { id: "other" });
    Object.assign(command.event, { id: "other" });
    return u.run(fn);
  } }, command).ok).toBe(true);
  expect(st.port.all("SELECT version FROM criterion")).toEqual([]);
  expect(st.port.all("SELECT id,created_by FROM event WHERE id='confirmed'")).toEqual([{ id: "confirmed", created_by: "qa" }]);
});
it.each(["edit", "remove"])("N15 повтор %s v1", op => {
  expect(writeCriterionChange(unit(), create("one")).ok).toBe(true);
  if (op === "remove") expect(writeCriterionChange(unit(), vote("removed", 1)).ok).toBe(true);
  expect(unit().run(tx => appendEvent(tx, { ...input("bad").event, confidence: "observed", actor: { kind: "identity", id: "qa" },
    action: "criterion." + op, result: "ok", entityRefs: [{ type: "criterion", id: "check", rev: 1 }],
    payload: { id: "check", task_id: "ship", version: 1, decision_id: op === "remove" ? "vote" : null } })).ok).toBe(true);
  const change = { op: "edit", id: "check", text: "recovers" } as const;
  const next = op === "remove" ? create("again") : { ...ship("again"), change };
  expect(writeCriterionChange(unit(), next)).toMatchObject(unavailable);
  expect(st.port.all("SELECT version FROM criterion")).toEqual(op === "remove" ? [] : [{ version: 1 }]);
  expect(st.port.all("SELECT id FROM event WHERE id='again'")).toEqual([]);
});
it("G08 отказ COMMIT и повтор удаления v2", () => {
  prepareV2();
  st.port.run("PRAGMA foreign_keys=ON");
  st.port.run("CREATE TABLE parent(id INTEGER PRIMARY KEY)");
  st.port.run("CREATE TABLE child(ref INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)");
  st.port.run("CREATE TRIGGER bad AFTER INSERT ON event BEGIN INSERT INTO child VALUES(1); END");
  expect(writeCriterionChange(unit(), vote("confirmed", 2))).toMatchObject({ ok: false, error: { code: "transaction_aborted" } });
  expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 2 }]);
  expect(events()).toHaveLength(3);
  st.port.run("INSERT INTO parent VALUES(1)");
  expect(writeCriterionChange(unit(), vote("confirmed", 2)).ok).toBe(true);
  expect(st.port.all("SELECT version FROM criterion")).toEqual([]);
  expect(events()).toHaveLength(4);
  const row = st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE id='confirmed'")!;
  expect(JSON.parse(row.payload_json)).toMatchObject({ id: "check", version: 2, decision_id: "vote2" });
});

it("N03 недоступный метод порта не маскирует исключение его тела", () => {
  const trap = (): never => { throw new TypeError("run"); };
  expect(writeCriterionChange(new Proxy(unit(), { get: trap }), create("one"))).toMatchObject(unavailable);
  expect(() => writeCriterionChange({ ...unit(), run: trap }, create("one"))).toThrow("run");
});

function editAfterDamage(taskId: string | undefined, brokenJson = false) {
  const first = add("first");
  const criterion = { ...first.change.criterion, task_id: "x" };
  expect(writeCriterionChange(unit(), { ...first, task_id: "x", change: { op: "add", criterion } }))
    .toMatchObject({ ok: true, value: { criteria: [{ version: 1 }] } });
  expect(unit().run(tx => appendEvent(tx, { ...input("bad").event, confidence: "observed", actor: { kind: "identity", id: "qa" },
    action: "criterion.edit", result: "ok", entityRefs: [{ type: "criterion", id: "check", rev: 1 }],
    payload: { id: "check", task_id: taskId, version: 0, decision_id: null } })).ok).toBe(true);
  if (brokenJson) {
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{' WHERE id='bad'");
  }
  return writeCriterionChange(unit(), { ...input("next"), task_id: "x", change: { op: "edit", id: "check", text: "recovers" } });
}
it("P7-05c R3-06 чужая версия 0 не блокирует правку", () => {
  expect(editAfterDamage("y")).toMatchObject({ ok: true, value: { criteria: [{ version: 2 }] } });
  expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 2 }]);
  expect(st.port.all("SELECT id,action FROM event ORDER BY rowid")).toEqual([
    { id: "first", action: "criterion.add" }, { id: "bad", action: "criterion.edit" }, { id: "next", action: "criterion.edit" },
  ]);
});
it.each([["x", false], [undefined, false], ["", false], [" ", false], ["y", true]] as const)(
  "P7-05c R3-06 недостоверная история task_id=%s, повреждение JSON=%s", (id, broken) => {
    expect(editAfterDamage(id, broken)).toMatchObject(unavailable);
    expect(st.port.all("SELECT version FROM criterion")).toEqual([{ version: 1 }]);
    expect(events()).toEqual([{ id: "first" }, { id: "bad" }]);
  },
);
