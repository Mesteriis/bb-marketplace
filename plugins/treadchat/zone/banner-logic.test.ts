import { describe, expect, it } from "vitest";
import { answersLine, feedRows, groupRows, neighborKey, rowKey, restoreStateOf, tabMode, withoutRemoved, zoneRows } from "./banner-logic";
import type { Item } from "./schema";
import type { ItemState, StoredView } from "./store";

function item(id: string, extra: Partial<Item> = {}): Item {
  return { id, title: `Item ${id}`, badges: [], evidence: [], history: [], summary: "", details: "", draft: "", draftLabel: "Draft", draftFormat: "markdown", actions: [], variations: [], closing: false, ...extra } as Item;
}

function view(id: number, publishedAt: string, items: Item[], states: Record<string, ItemState> = {}, extra: Partial<StoredView> = {}): StoredView {
  return {
    id,
    threadId: "thr_a",
    key: `k${id}`,
    view: { title: `View ${id}`, summary: "", sections: [{ title: "", items }], layout: "cards", numbered: true } as unknown as StoredView["view"],
    cwd: null,
    publishedAt,
    hiddenAt: null,
    items: Object.fromEntries(Object.entries(states).map(([key, state]) => [key, { state, result: null }])),
    ...extra,
  };
}

const ids = (rows: ReturnType<typeof zoneRows>) => rows.map((row) => `${row.view.id}:${row.item.id}`);

describe("zoneRows", () => {
  it("lists the newest view first, items in published order", () => {
    const older = view(1, "2026-12-07T09:00:00Z", [item("a"), item("b")]);
    const newer = view(2, "2026-12-07T10:00:00Z", [item("c")]);
    expect(ids(zoneRows([older, newer], "thr_a"))).toEqual(["2:c", "1:a", "1:b"]);
  });

  it("done and dismissed items sink below the open ones, withdrawn ones are gone", () => {
    const newer = view(2, "2026-12-07T10:00:00Z", [item("c"), item("d")], { c: "done", d: "dismissed" });
    const older = view(1, "2026-12-07T09:00:00Z", [item("a"), item("b"), item("w")], { w: "withdrawn", b: "staged" });
    expect(ids(zoneRows([newer, older], "thr_a"))).toEqual(["1:a", "1:b", "2:c", "2:d"]);
  });

  it("a removed item is gone from the rows, done or not", () => {
    const v = view(2, "2026-12-07T10:00:00Z", [item("a"), item("b"), item("c")], { b: "removed", c: "done" });
    expect(ids(zoneRows([v], "thr_a"))).toEqual(["2:a", "2:c"]);
  });

  it("skips a hidden view", () => {
    const hidden = view(3, "2026-12-07T11:00:00Z", [item("h")], {}, { hiddenAt: "2026-12-07T11:30:00Z" });
    expect(ids(zoneRows([hidden], "thr_a"))).toEqual([]);
  });

  it("another thread's view shows only the items that name this thread", () => {
    const foreign = view(4, "2026-12-07T12:00:00Z", [item("x", { thread: "thr_a" }), item("y")], {}, { threadId: "thr_b" });
    expect(ids(zoneRows([foreign], "thr_a"))).toEqual(["4:x"]);
  });

  it("the closing step is the last open row of its view", () => {
    const v = view(5, "2026-12-07T12:00:00Z", [item("then", { closing: true }), item("a"), item("b")]);
    expect(ids(zoneRows([v], "thr_a"))).toEqual(["5:a", "5:b", "5:then"]);
  });
});

describe("withoutRemoved", () => {
  it("drops the removed items from the view's sections and keeps the rest", () => {
    const v = view(7, "2026-12-07T10:00:00Z", [item("a"), item("b"), item("c")], { b: "removed", c: "done" });
    expect(withoutRemoved(v).view.sections.flatMap((section) => section.items.map((i) => i.id))).toEqual(["a", "c"]);
  });
  it("returns the same object when nothing was removed", () => {
    const v = view(8, "2026-12-07T10:00:00Z", [item("a")], {});
    expect(withoutRemoved(v)).toBe(v);
  });
});

const question = { fields: [{ id: "f", label: "F", type: "single", options: ["a", "b"] }] } as unknown as Item["question"];
const design = [{ label: "A", image: "a.png" }] as unknown as Item["variations"];
const keys = (groups: ReturnType<typeof groupRows>) => groups.map((group) => `${group.kind}:${group.rows.map((row) => row.item.id).join(",")}`);

describe("groupRows", () => {
  it("groups open rows by what they ask, in the order questions, tasks, design, and the finished ones last", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("t"), item("q", { question }), item("d", { variations: design }), item("old", { question }), item("gone", {})], { old: "done", gone: "dismissed" });
    expect(keys(groupRows(zoneRows([v], "thr_a")))).toEqual(["question:q", "task:t", "design:d", "answered:old,gone"]);
  });

  it("leaves out a group with no rows, and keeps the published order inside a group", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("q2", { question }), item("q1", { question })]);
    expect(keys(groupRows(zoneRows([v], "thr_a")))).toEqual(["question:q2,q1"]);
    expect(groupRows([])).toEqual([]);
  });
});

describe("tabMode", () => {
  const NOW = Date.parse("2026-12-08T12:00:00Z");
  const open = (extra: Partial<Item> = {}) => zoneRows([view(1, "2026-12-08T11:00:00Z", [item("a", extra)])], "thr_a");
  const answered = (publishedAt: string) => zoneRows([view(2, publishedAt, [item("b")], { b: "done" })], "thr_a");

  it("is expanded while something waits, until the owner folds it to the message", () => {
    expect(tabMode(open(), null, NOW)).toBe("expanded");
    expect(tabMode(open(), true, NOW)).toBe("expanded");
    expect(tabMode(open(), false, NOW)).toBe("header");
  });

  it("with nothing waiting shows only the header row when something was answered lately, else nothing", () => {
    expect(tabMode(answered("2026-12-08T10:00:00Z"), null, NOW)).toBe("header");
    expect(tabMode(answered("2026-12-08T10:00:00Z"), true, NOW)).toBe("expanded");
    expect(tabMode(answered("2026-12-01T10:00:00Z"), null, NOW)).toBe("hidden");
    expect(tabMode([], true, NOW)).toBe("hidden");
  });
});

describe("answersLine", () => {
  it("counts the answers that go with the message, in Russian", () => {
    expect(answersLine(0)).toBe("Ответы уйдут вместе с сообщением");
    expect(answersLine(1)).toBe("1 ответ уйдёт вместе с сообщением");
    expect(answersLine(2)).toBe("2 ответа уйдут вместе с сообщением");
    expect(answersLine(5)).toBe("5 ответов уйдут вместе с сообщением");
    expect(answersLine(11)).toBe("11 ответов уйдут вместе с сообщением");
    expect(answersLine(21)).toBe("21 ответ уйдёт вместе с сообщением");
  });
});

describe("neighborKey and restoreStateOf", () => {
  it("after a removal selects the row below, else the row above, else nothing", () => {
    const rows = zoneRows([view(1, "2026-12-07T10:00:00Z", [item("a"), item("b"), item("c")])], "thr_a");
    expect(neighborKey(rows, "1:a")).toBe("1:b");
    expect(neighborKey(rows, "1:c")).toBe("1:b");
    expect(neighborKey(rows.slice(0, 1), "1:a")).toBeNull();
    expect(rowKey(rows[1]!)).toBe("1:b");
  });

  it("Undo puts a staged or open item back as open, and a finished one as it was", () => {
    expect(restoreStateOf("open")).toBe("open");
    expect(restoreStateOf("staged")).toBe("open");
    expect(restoreStateOf("done")).toBe("done");
    expect(restoreStateOf("dismissed")).toBe("dismissed");
  });
});

describe("a blocking question that is still waited on", () => {
  const waiting = (id: string, extra: Partial<StoredView["items"][string]> = {}) => ({ [id]: { state: "open" as ItemState, result: null, waiting: true, ...extra } });

  it("is left out of the zone's rows, the others stay", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("blocked", { question }), item("plain", { question })]);
    v.items = { ...waiting("blocked") };
    expect(ids(zoneRows([v], "thr_a"))).toEqual(["1:plain"]);
  });

  it("comes back as an ordinary question once the wait is over (no mark)", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("blocked", { question })], { blocked: "open" });
    expect(ids(zoneRows([v], "thr_a"))).toEqual(["1:blocked"]);
  });
});

describe("feedRows", () => {
  it("lists every unanswered item, the blocking one flagged, and nothing answered", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("blocked", { question }), item("plain", { question }), item("task"), item("old", { question }), item("gone", { question })], { old: "done", gone: "removed" });
    v.items = { ...v.items, blocked: { state: "open", result: null, waiting: true } };
    expect(feedRows([v], "thr_a").map((row) => `${row.item.id}:${row.waiting}`)).toEqual(["blocked:true", "plain:false", "task:false"]);
  });

  it("a staged answer is still unanswered", () => {
    const v = view(1, "2026-12-07T10:00:00Z", [item("s", { question })], { s: "staged" });
    expect(feedRows([v], "thr_a").map((row) => row.item.id)).toEqual(["s"]);
  });
});
