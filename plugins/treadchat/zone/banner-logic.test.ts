import { describe, expect, it } from "vitest";
import { withoutRemoved, zoneRows } from "./banner-logic";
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
