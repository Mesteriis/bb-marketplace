// P3D-01c (D677, D720): удерживается то, что создаёт либо продолжает работу; остановка своей попытки проходит.
import { describe, expect, it } from "vitest";
import { INTENT_KINDS } from "./effect-classes.ts";
import { ALWAYS_HELD_KINDS, STOP_KINDS, createEffectHold, heldList, isHeldRow } from "./effect-hold.ts";

const row = (kind: string, dedupeKey: string, payload: unknown = {}) => ({ kind, dedupeKey, payload });
const envelope = (kind: string) => ({ envelope: { kind, payload: "{}" } });
const OWN_STOP = 'attempt.stop:["t1","a1"]';

describe("перечни удержания", () => {
  it("два перечня вместе — ровно шесть видов намерений, без пересечения", () => {
    expect([...ALWAYS_HELD_KINDS, ...STOP_KINDS].sort()).toEqual(["node.send", "thread.archive", "thread.get", "thread.send", "thread.spawn", "thread.stop"]);
    expect(ALWAYS_HELD_KINDS.filter((k) => (STOP_KINDS as readonly string[]).includes(k))).toEqual([]);
    expect(Object.keys(INTENT_KINDS).sort()).toEqual([...ALWAYS_HELD_KINDS, ...STOP_KINDS].sort());
    expect([...STOP_KINDS].sort()).toEqual(["node.send", "thread.stop"]);
  });
});

describe("isHeldRow", () => {
  it("остановка своей попытки не удерживается: на своём узле и конвертом на чужом", () => {
    expect(isHeldRow(row("thread.stop", OWN_STOP, { threadId: "th1" }))).toBe(false);
    expect(isHeldRow(row("node.send", OWN_STOP, envelope("attempt.stop")))).toBe(false);
  });
  it("остановка без ключа остановки попытки удержана (дубль, откат запуска)", () => {
    expect(isHeldRow(row("thread.stop", "dispatch:stop:d1", { threadId: "th1" }))).toBe(true);
    expect(isHeldRow(row("thread.stop", "x:attempt.stop:y", { threadId: "th1" }))).toBe(true);
  });
  it("node.send с другим конвертом, без конверта или без ключа остановки удержан", () => {
    expect(isHeldRow(row("node.send", OWN_STOP, envelope("remote.dispatch")))).toBe(true);
    expect(isHeldRow(row("node.send", OWN_STOP, {}))).toBe(true);
    expect(isHeldRow(row("node.send", OWN_STOP, null))).toBe(true);
    expect(isHeldRow(row("node.send", "dispatch:remote:d1", envelope("attempt.stop")))).toBe(true);
  });
  it.each(["thread.spawn", "thread.send", "thread.archive", "thread.get"])("%s удержан даже с ключом остановки", (kind) => {
    expect(isHeldRow(row(kind, OWN_STOP, envelope("attempt.stop")))).toBe(true);
  });
  it("вид вне обоих перечней удержан", () => {
    expect(isHeldRow(row("thread.rename", OWN_STOP))).toBe(true);
    expect(isHeldRow(row("toString", OWN_STOP))).toBe(true);
  });
});

describe("createEffectHold", () => {
  const queued = (id: string, kind: string, effectClass: "read" | "idempotent" | "mutating", attempts: number, dedupeKey = `k:${id}`) =>
    ({ id, kind, effectClass, attempts, dedupeKey, payload: {} });

  it("новое состояние удерживает; после release — ничего; второе состояние независимо", () => {
    const hold = createEffectHold();
    const other = createEffectHold();
    const spawn = queued("o1", "thread.spawn", "mutating", 0, "dispatch:d1");
    expect([hold.engaged(), hold.holds(spawn), hold.holds(queued("s1", "thread.stop", "idempotent", 0, OWN_STOP))]).toEqual([true, true, false]);
    hold.release();
    expect([hold.engaged(), hold.holds(spawn), other.engaged(), other.holds(spawn)]).toEqual([false, false, true, true]);
  });
});

describe("после сверки держится только оставшееся с прошлого запуска, чей повтор опасен", () => {
  const queued = (id: string, kind: string, effectClass: "read" | "idempotent" | "mutating", attempts: number) =>
    ({ id, kind, effectClass, attempts, dedupeKey: `k:${id}`, payload: {} });
  const rows = [
    queued("spawn-sent", "thread.spawn", "mutating", 1), queued("send-sent", "thread.send", "mutating", 2), queued("node-sent", "node.send", "mutating", 1),
    queued("spawn-new", "thread.spawn", "mutating", 0), queued("send-new", "thread.send", "mutating", 0),
    queued("stop", "thread.stop", "idempotent", 3), queued("archive", "thread.archive", "idempotent", 1), queued("get", "thread.get", "read", 1),
  ];
  const held = (hold: ReturnType<typeof createEffectHold>, list = rows) => list.filter((one) => hold.holds(one)).map((one) => one.id);

  it("до сверки — всё, как прежде; после — только изменяющее действие, которое уже брали в выдачу", () => {
    const hold = createEffectHold();
    hold.inherit(["spawn-sent", "send-sent", "node-sent"]);
    expect(held(hold)).toEqual(rows.map((one) => one.id));
    hold.reconciled();
    expect(held(hold)).toEqual(["spawn-sent", "send-sent", "node-sent"]);
  });

  it("строка, появившаяся после старта, не держится; повторный список прошлого запуска прежний не заменяет", () => {
    const hold = createEffectHold();
    hold.inherit(["spawn-sent"]);
    hold.inherit(["later"]);
    hold.reconciled();
    expect(held(hold, [...rows, queued("later", "thread.spawn", "mutating", 1)])).toEqual(["spawn-sent"]);
  });

  it("список прошлого запуска не прочитан — опасное держится всё", () => {
    const hold = createEffectHold();
    hold.reconciled();
    expect(held(hold)).toEqual(["spawn-sent", "send-sent", "node-sent"]);
  });
});

// P3D-01d: список и отпечаток, которые владелец подтверждает. Отпечатки посчитаны `shasum` вне проверяемого кода.
describe("heldList", () => {
  const line = (id: string, kind: string, dedupeKey: string) => ({ id, kind, dedupeKey, payload: {} });

  it("одна удержанная строка — sha256 записи [\"o1\"]; пустой список — sha256 записи []", () => {
    expect(heldList([line("o1", "thread.spawn", "dispatch:o1")]))
      .toEqual({ ids: ["o1"], hash: "915ca4cf87b8e7a7cfaf2295a7015100ec1677560b4b535bbc208a4e668a2832" });
    expect(heldList([])).toEqual({ ids: [], hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945" });
  });

  it("остановка без ключа остановки попытки входит, остановка своей попытки и обязательство остановки — нет", () => {
    const pending = [
      line("o1", "thread.spawn", "dispatch:o1"), line("s1", "thread.stop", "dispatch:stop:d1"),
      line("s2", "thread.stop", OWN_STOP), line("s3", "request_stop", "request:1"),
    ];
    expect(heldList(pending)).toEqual({ ids: ["o1", "s1"], hash: "1ec8db8a7ff5c5a11e8332685de10ad27e3c738fc30fb034c83355d5983eed46" });
  });

  it("снятое удержание состояния передаётся третьей стороной: что держать, решает поданный предикат", () => {
    expect(heldList([line("o1", "thread.spawn", "dispatch:o1")], () => false).ids).toEqual([]);
  });
});
