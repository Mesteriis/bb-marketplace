// P3A-06: inbox — дедупликация входящих (ТЗ R18), `INSERT … ON CONFLICT(source, source_key) DO NOTHING`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "./unit-of-work.ts";
import { markInboxProcessed, putInbox, type InboxInput } from "./inbox.ts";

let st: TestStorage;
let uow: UnitOfWork;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
});
afterEach(() => st.close());

const input = (over: Partial<InboxInput> = {}): InboxInput => ({
  id: "i1", source: "bb", sourceKey: "bb:thread.created:thr_1:3", payload: { threadId: "thr_1" }, receivedTs: 100, ...over,
});
const count = () => st.port.get("SELECT COUNT(*) AS n FROM inbox");

describe("putInbox", () => {
  it("(5) inbox.put('bb','bb:thread.created:thr_1:3',…) дважды → одна строка, второй вызов duplicate=true с id первой", () => {
    expect(uow.run((tx) => putInbox(tx, input()))).toEqual({ ok: true, value: { id: "i1", duplicate: false } });
    expect(uow.run((tx) => putInbox(tx, input({ id: "i2", payload: { threadId: "other" } })))).toEqual({ ok: true, value: { id: "i1", duplicate: true } });
    expect(count()).toEqual({ n: 1 });
    expect(st.port.get("SELECT id, source, source_key, payload_json, received_ts, processed_at, result, created_by FROM inbox")).toEqual({
      id: "i1", source: "bb", source_key: "bb:thread.created:thr_1:3", payload_json: '{"threadId":"thr_1"}', received_ts: 100,
      processed_at: null, result: null, created_by: "bb",
    });
  });

  it("повтор не сбрасывает уже обработанное", () => {
    uow.run((tx) => putInbox(tx, input()));
    uow.run((tx) => markInboxProcessed(tx, "i1", { now: 150, result: "ok" }));
    expect(uow.run((tx) => putInbox(tx, input({ id: "i3" })))).toEqual({ ok: true, value: { id: "i1", duplicate: true } });
    expect(st.port.get("SELECT processed_at, result FROM inbox")).toEqual({ processed_at: 150, result: "ok" });
  });

  it("тот же ключ из другого источника — отдельная строка; источник node:<id> допустим", () => {
    uow.run((tx) => putInbox(tx, input()));
    expect(uow.run((tx) => putInbox(tx, input({ id: "i2", source: "node:n7", sourceKey: "bb:thread.created:thr_1:3" })))).toEqual({
      ok: true, value: { id: "i2", duplicate: false },
    });
    expect(uow.run((tx) => putInbox(tx, input({ id: "i3", source: "node:n7", sourceKey: "node:n7:12" })))).toEqual({
      ok: true, value: { id: "i3", duplicate: false },
    });
    expect(count()).toEqual({ n: 3 });
    expect(st.port.get("SELECT created_by FROM inbox WHERE id = 'i2'")).toEqual({ created_by: "node:n7" });
  });

  it("QA-183-01: дубль ищется с учётом source: одинаковый ключ у разных источников — две строки, повтор возвращает id своего источника", () => {
    uow.run((tx) => putInbox(tx, input({ id: "A", source: "bb", sourceKey: "k1" })));
    uow.run((tx) => putInbox(tx, input({ id: "B", source: "node:n1", sourceKey: "k1" })));
    expect(count()).toEqual({ n: 2 });
    expect(uow.run((tx) => putInbox(tx, input({ id: "C", source: "node:n1", sourceKey: "k1" })))).toEqual({ ok: true, value: { id: "B", duplicate: true } });
    expect(uow.run((tx) => putInbox(tx, input({ id: "D", source: "bb", sourceKey: "k1" })))).toEqual({ ok: true, value: { id: "A", duplicate: true } });
  });

  it.each([
    ["id_required", { id: "" }],
    ["source_invalid", { source: "" }],
    ["source_invalid", { source: "telegram" }],
    ["source_invalid", { source: "node:" }],
    ["source_key_required", { sourceKey: "  " }],
    ["payload_not_canonical", { payload: undefined as never }],
    ["received_ts_invalid", { receivedTs: Number.NaN }],
  ])("%s: отказ, строк 0", (reason, over) => {
    const r = uow.run((tx) => putInbox(tx, input(over)));
    expect(!r.ok && r.error.code).toBe("invalid_argument");
    expect(!r.ok && r.error.reason).toBe(reason);
    expect(count()).toEqual({ n: 0 });
  });

  it("исключение после записи откатывает входящее (одна транзакция с обработчиком)", () => {
    expect(() =>
      uow.run((tx) => {
        putInbox(tx, input());
        throw new Error("сбой");
      }),
    ).toThrow("сбой");
    expect(count()).toEqual({ n: 0 });
  });
});

describe("markInboxProcessed", () => {
  it("первая отметка пишет processed_at и result; повторная — отказ already_processed", () => {
    uow.run((tx) => putInbox(tx, input()));
    expect(uow.run((tx) => markInboxProcessed(tx, "i1", { now: 150, result: "ok" })).ok).toBe(true);
    const again = uow.run((tx) => markInboxProcessed(tx, "i1", { now: 160, result: "ok2" }));
    expect(!again.ok && again.error.reason).toBe("already_processed");
    expect(st.port.get("SELECT processed_at, result FROM inbox")).toEqual({ processed_at: 150, result: "ok" });
  });

  it("неизвестная строка: not_found", () => {
    const r = uow.run((tx) => markInboxProcessed(tx, "nope", { now: 1, result: "ok" }));
    expect(!r.ok && r.error.reason).toBe("not_found");
  });
});
