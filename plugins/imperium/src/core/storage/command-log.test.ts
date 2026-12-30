// P3A-05, проверка (3): журнал команд и дедупликация (A09, R08).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { appendEvent } from "./journal.ts";
import { findCommand, recordCommand, type CommandEnvelope } from "./command-log.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const envelope = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  commandId: "c1",
  name: "accept_task",
  actor: { kind: "user", id: "owner" },
  expectedRev: 3,
  issuedAt: 2000,
  ...over,
});

describe("recordCommand / findCommand", () => {
  it("findCommand до записи → undefined; после — сохранённый исход", () => {
    expect(uow.read((r) => findCommand(r, "c1"))).toBeUndefined();
    const rec = uow.run((tx) => recordCommand(tx, envelope(), { status: "ok", eventId: "e1" }));
    expect(rec.ok && rec.value).toEqual({ recorded: true, outcome: { status: "ok", eventId: "e1" } });
    expect(uow.read((r) => findCommand(r, "c1"))).toEqual({
      commandId: "c1",
      name: "accept_task",
      actor: { kind: "user", id: "owner" },
      expectedRev: 3,
      outcome: { status: "ok", eventId: "e1" },
    });
    expect(st.port.get("SELECT created_at, created_by FROM command_log")).toEqual({ created_at: 2000, created_by: "owner" });
  });

  it("повтор той же команды: вторая запись не меняет исход и сообщает recorded=false с прежним исходом", () => {
    uow.run((tx) => recordCommand(tx, envelope(), { status: "ok", eventId: "e1" }));
    const again = uow.run((tx) => recordCommand(tx, envelope({ name: "другое" }), { status: "rejected" }));
    expect(again.ok && again.value).toEqual({ recorded: false, outcome: { status: "ok", eventId: "e1" } });
    expect(st.port.get("SELECT COUNT(*) AS n, MIN(name) AS name FROM command_log")).toEqual({ n: 1, name: "accept_task" });
  });

  it("повторное исполнение команды не пишет второго события (шаги ADR-0003 §1)", () => {
    const execute = () =>
      uow.run((tx) => {
        if (findCommand(tx, "c1") !== undefined) return "replayed" as const;
        appendEvent(tx, {
          id: `e-${Math.random()}`, originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed",
          actor: { kind: "user", id: "owner" }, action: "task.accepted", correlationId: "c1", entityRefs: [], result: "ok", commandId: "c1",
        });
        recordCommand(tx, envelope(), { status: "ok" });
        return "executed" as const;
      });
    const first = execute();
    const second = execute();
    expect([first.ok && first.value, second.ok && second.value]).toEqual(["executed", "replayed"]);
    expect(st.port.get("SELECT COUNT(*) AS n FROM event")).toEqual({ n: 1 });
  });

  it("откат единицы работы не оставляет запись команды", () => {
    expect(() =>
      uow.run((tx) => {
        recordCommand(tx, envelope(), { status: "ok" });
        throw new Error("сбой");
      }),
    ).toThrow("сбой");
    expect(uow.read((r) => findCommand(r, "c1"))).toBeUndefined();
  });

  it("expectedRev не задан → NULL → undefined; пустой commandId и name отвергаются", () => {
    uow.run((tx) => recordCommand(tx, { ...envelope(), expectedRev: undefined }, { status: "ok" }));
    expect(uow.read((r) => findCommand(r, "c1"))?.expectedRev).toBeUndefined();
    const noId = uow.run((tx) => recordCommand(tx, envelope({ commandId: "" }), { status: "ok" }));
    expect(!noId.ok && noId.error.reason).toBe("command_id_required");
    const noName = uow.run((tx) => recordCommand(tx, envelope({ commandId: "c2", name: " " }), { status: "ok" }));
    expect(!noName.ok && noName.error.reason).toBe("name_required");
    expect(st.port.get("SELECT COUNT(*) AS n FROM command_log")).toEqual({ n: 1 });
  });

  it("actor команды обязателен", () => {
    const r = uow.run((tx) => recordCommand(tx, envelope({ actor: { kind: "user", id: "" } }), { status: "ok" }));
    expect(!r.ok && r.error.reason).toBe("actor_required");
    expect(st.port.get("SELECT COUNT(*) AS n FROM command_log")).toEqual({ n: 0 });
  });

  it("не представимый канонически исход (Date, разреженный массив) — отказ payload_not_canonical, не молчаливое {}", () => {
    for (const outcome of [{ at: new Date(5) }, { list: new Array(2) }]) {
      const r = uow.run((tx) => recordCommand(tx, envelope(), outcome));
      expect(!r.ok && r.error.reason).toBe("payload_not_canonical");
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM command_log")).toEqual({ n: 0 });
  });
});
