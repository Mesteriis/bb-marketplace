import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, createStore, describeItems, openItems, type ItemState } from "./store.js";
import { parseView, type View } from "./schema.js";

function store() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createStore(db);
}

function view(title: string, ids: string[]): View {
  return parseView({ title, sections: [{ items: ids.map((id) => ({ id, title: `Item ${id}` })) }] });
}

function ids(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);
}

function states(stored: { items: Record<string, { state: ItemState }> }, wanted: ItemState): string[] {
  return Object.entries(stored.items)
    .filter(([, record]) => record.state === wanted)
    .map(([id]) => id)
    .sort();
}

const NOW = "2026-12-07T10:00:00Z";
const LATER = "2026-12-07T11:00:00Z";
const result = { label: "Answer in draft", at: NOW, draft: "Yes" };

describe("zone store views", () => {
  it("store keeps open items of other views", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ids("a", 10)), null, NOW);
    s.publish("t1", "b", view("B", ids("b", 10)), null, NOW);
    s.publish("t1", "b", view("B", ids("b", 5)), null, LATER);
    const viewA = s.get(a.id)!;
    expect(viewA.view.sections[0]!.items).toHaveLength(10);
    expect(s.forThread("t1").map((v) => v.key).sort()).toEqual(["a", "b"]);
    expect(openItems(s.forThread("t1")).filter((row) => row.key === "a")).toHaveLength(10);
    expect(openItems(s.forThread("t1")).filter((row) => row.key === "b")).toHaveLength(5);
  });

  it("lists all 20 open items across 3 views", () => {
    const s = store();
    s.publish("t1", "a", view("A", ids("a", 8)), null, NOW);
    s.publish("t1", "b", view("B", ids("b", 7)), null, NOW);
    s.publish("t1", "c", view("C", ids("c", 5)), null, NOW);
    s.publish("t1", "c", view("C", ids("c", 5)), null, LATER);
    const open = openItems(s.forThread("t1"));
    expect(open).toHaveLength(20);
    expect(new Set(open.map((row) => row.key))).toEqual(new Set(["a", "b", "c"]));
  });

  it("same key replaces only that view", () => {
    const s = store();
    const first = s.publish("t1", "a", view("A v1", ["x"]), null, NOW);
    const other = s.publish("t1", "b", view("B", ["y"]), null, NOW);
    const second = s.publish("t1", "a", view("A v2", ["z"]), null, LATER);
    expect(second.id).toBe(first.id);
    expect(s.get(first.id)!.view.title).toBe("A v2");
    expect(s.get(first.id)!.view.sections[0]!.items.map((item) => item.id)).toEqual(["z"]);
    expect(s.get(other.id)!.view.title).toBe("B");
    expect(s.forThread("t1")).toHaveLength(2);
  });

  it("another thread's same key is a different view", () => {
    const s = store();
    const one = s.publish("t1", "a", view("A", ["x"]), null, NOW);
    const two = s.publish("t2", "a", view("A", ["x"]), null, NOW);
    expect(two.id).not.toBe(one.id);
    expect(s.forThread("t1")).toHaveLength(1);
  });

  it("done items clear only within their view on republish", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["a1", "a2"]), null, NOW);
    const b = s.publish("t1", "b", view("B", ["b1", "b2"]), null, NOW);
    s.setItem(a.id, "a1", { state: "done", result: null }, NOW);
    s.setItem(b.id, "b1", { state: "done", result: null }, NOW);
    s.setItem(b.id, "b2", { state: "dismissed", result: null }, NOW);
    // B is republished with its done and dismissed rows gone, and a new one.
    const republished = s.publish("t1", "b", view("B", ["b3"]), null, LATER);
    expect(Object.keys(republished.items)).toEqual([]);
    // Ids that come back do not resurrect: the stale rows are gone.
    const again = s.publish("t1", "b", view("B", ["b1", "b2", "b3"]), null, LATER);
    expect(states(again, "done")).toEqual([]);
    expect(s.get(a.id)!.items["a1"]!.state).toBe("done");
  });

  it("a republished item that is still in the view keeps its state", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["a1", "a2"]), null, NOW);
    s.setItem(a.id, "a1", { state: "done", result: null }, NOW);
    const again = s.publish("t1", "a", view("A", ["a1", "a2", "a3"]), null, LATER);
    expect(again.items["a1"]!.state).toBe("done");
  });
});

describe("zone store answer states", () => {
  it("open -> staged -> done through markAnswered", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    const staged = s.stage("t1", a.id, "q", result, NOW);
    expect(staged.previous).toBe("open");
    expect(staged.stored!.items["q"]).toMatchObject({ state: "staged", result });
    const answered = s.markAnswered("t1", a.id, "q", LATER);
    expect(answered.previous).toBe("staged");
    expect(answered.stored!.items["q"]).toMatchObject({ state: "done", result });
  });

  it("staged -> open through reopen, dropping the staged answer", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    s.stage("t1", a.id, "q", result, NOW);
    const reopened = s.reopen("t1", a.id, "q", LATER);
    expect(reopened.previous).toBe("staged");
    expect(reopened.stored!.items["q"]).toMatchObject({ state: "open", result: null });
  });

  it("markAnswered and reopen leave an item that is not staged alone", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    expect(s.markAnswered("t1", a.id, "q", NOW)).toMatchObject({ previous: "open", changed: false });
    expect(s.reopen("t1", a.id, "q", NOW)).toMatchObject({ previous: "open", changed: false });
    expect(s.get(a.id)!.items["q"]?.state ?? "open").toBe("open");
  });

  it("refuses a view that belongs to another thread", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    expect(s.stage("t2", a.id, "q", result, NOW)).toEqual({ stored: null, previous: null, changed: false });
    expect(s.withdrawItem("t2", a.id, "q", NOW).changed).toBe(false);
    expect(s.get(a.id)!.items["q"]).toBeUndefined();
  });

  it("withdrawn items are not listed as open and say what they were", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q1", "q2"]), null, NOW);
    s.stage("t1", a.id, "q1", result, NOW);
    const withdrawn = s.withdrawItem("t1", a.id, "q1", LATER);
    expect(withdrawn.previous).toBe("staged");
    expect(withdrawn.changed).toBe(true);
    expect(withdrawn.stored!.items["q1"]!.state).toBe("withdrawn");
    expect(openItems(s.forThread("t1")).map((row) => row.item.id)).toEqual(["q2"]);
    expect(describeItems(s.get(a.id)!)[0]).toMatch(/^\[withdrawn\] q1/);
    // A withdrawn item stays withdrawn when marked answered or reopened.
    expect(s.markAnswered("t1", a.id, "q1", LATER).changed).toBe(false);
    expect(s.reopen("t1", a.id, "q1", LATER).changed).toBe(false);
  });

  it("withdrawing a whole view reports which staged answers it removed", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q1", "q2", "q3"]), null, NOW);
    s.stage("t1", a.id, "q1", result, NOW);
    s.setItem(a.id, "q2", { state: "done", result: null }, NOW);
    const out = s.withdrawView("t1", "a", LATER);
    expect(out.stagedItemIds).toEqual(["q1"]);
    expect(s.forThread("t1")).toEqual([]);
    expect(s.withdrawView("t1", "a", LATER).stagedItemIds).toEqual([]);
  });

  it("republishing without a staged item reports it so the caller can drop the staged line", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q1", "q2"]), null, NOW);
    s.stage("t1", a.id, "q1", result, NOW);
    s.stage("t1", a.id, "q2", result, NOW);
    const next = s.publish("t1", "a", view("A", ["q2", "q3"]), null, LATER);
    expect(next.removedStaged).toEqual(["q1"]);
    expect(next.items["q2"]!.state).toBe("staged");
    expect(next.items["q1"]).toBeUndefined();
  });

  it("an agent-set status does not override a withdrawn item", () => {
    const s = store();
    const withStatus = parseView({
      title: "A",
      sections: [{ items: [{ id: "q", title: "Q", status: { label: "Working", complete: false } }] }],
    });
    const a = s.publish("t1", "a", withStatus, null, NOW);
    s.withdrawItem("t1", a.id, "q", NOW);
    expect(s.get(a.id)!.items["q"]!.state).toBe("withdrawn");
  });
});
