// P3A-05 исправление 1, B-1: отказ записи журнала или команды откатывает единицу работы целиком (ADR-0003 §1).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { appendEvent, verifyJournal, type EventInput } from "./journal.ts";
import { recordCommand } from "./command-log.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  st.port.run("INSERT INTO project (id, name, rev, created_at, updated_at, created_by) VALUES ('p', 'P', 1, 1, 1, 'x')");
});
afterEach(() => st.close());

const good: EventInput = {
  id: "e1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "user", id: "owner" },
  action: "project.renamed", correlationId: "c1", entityRefs: [{ type: "project", id: "p", rev: 2 }], result: "ok",
};
const rename = (tx: Parameters<Parameters<UnitOfWork["run"]>[0]>[0]) =>
  tx.updateByRev({ table: "project", key: { column: "id", value: "p" }, rev: 1, set: { name: "Q" } });
const untouched = () => {
  expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "P", rev: 1 });
  expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 0 });
};

describe("B-1: отказ записи прерывает всю единицу работы", () => {
  it.each([
    ["correlation_id_required", { correlationId: "" }],
    ["confidence_invalid", { confidence: "guessed" as never }],
    ["action_required", { action: " " }],
    ["actor_required", { actor: { kind: "user", id: "" } }],
    ["entity_refs_invalid", { entityRefs: [{ foo: 1 } as never] }],
    ["origin_required", { originNodeId: "" }],
  ])("%s: домен не фиксируется, снаружи один StorageResult с reason", (reason, override) => {
    const r = uow.run((tx) => {
      rename(tx);
      return appendEvent(tx, { ...good, ...override });
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe(reason);
    untouched();
  });

  it("успех: один уровень результата, домен и событие зафиксированы", () => {
    const r = uow.run((tx) => {
      rename(tx);
      return appendEvent(tx, good);
    });
    expect(r).toEqual({ ok: true, value: { id: "e1", originSeq: 1, duplicate: false } });
    expect(st.port.get("SELECT name, rev FROM project")).toEqual({ name: "Q", rev: 2 });
  });

  it("recordCommand с пустым commandId откатывает домен и событие", () => {
    const r = uow.run((tx) => {
      rename(tx);
      appendEvent(tx, good);
      return recordCommand(tx, { commandId: "", name: "n", actor: { kind: "user", id: "o" }, issuedAt: 1 }, { status: "ok" });
    });
    expect(!r.ok && r.error.reason).toBe("command_id_required");
    untouched();
    expect(st.port.get("SELECT COUNT(*) AS n FROM command_log")).toEqual({ n: 0 });
  });

  it("recordCommand: commandId не строка (вызов из JS) → отказ, а не TypeError (M-6)", () => {
    const r = uow.run((tx) => recordCommand(tx, { commandId: undefined as never, name: "n", actor: { kind: "u", id: "o" }, issuedAt: 1 }, {}));
    expect(!r.ok && r.error.reason).toBe("command_id_required");
  });

  it("payload, не представимый канонически (Date), отказ записи целиком", () => {
    const r = uow.run((tx) => {
      rename(tx);
      return appendEvent(tx, { ...good, payload: { at: new Date(5) } });
    });
    expect(!r.ok && r.error.reason).toBe("payload_not_canonical");
    untouched();
  });

  it("verifyJournal не пишет: только read, в том числе при порче", () => {
    uow.run((tx) => appendEvent(tx, good));
    const calls: string[] = [];
    const spy: UnitOfWork = {
      run: (fn) => (calls.push("run"), uow.run(fn)),
      read: (fn) => (calls.push("read"), uow.read(fn)),
    };
    verifyJournal(spy);
    st.port.run("DROP TRIGGER event_no_update");
    st.port.run("UPDATE event SET payload_json='{}' WHERE origin_seq=1");
    verifyJournal(spy, { full: true });
    expect(calls).toEqual(["read", "read"]);
  });
});
