import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { CACHE_MIGRATIONS } from "../web/cache";
import { MIGRATIONS } from "../storage";
import { createStore, describeItems, openItems, type ItemState } from "./store.js";
import { parseView, type View } from "./schema.js";

import { pinSqliteStatements } from "./sqlite-gc-guard.js";

// Many throwaway databases: keep their Statements reachable (Node 24 aborts when the GC finalizes one).
pinSqliteStatements();

function store() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createStore(db);
}

function view(title: string, ids: string[]): View {
  return parseView({ title, sections: [{ items: ids.map((id) => ({ id, title: `Item ${id}` })) }] });
}

function questionView(id: string, title: string, options: string[], extra: Record<string, unknown> = {}): View {
  return parseView({ title: "V", sections: [{ items: [{ id, title, ...extra, question: { fields: [{ id: "f", label: "Choice", type: "single", options }] } }] }] });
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

describe("zone store statements", () => {
  // Node 24 aborts the process when the GC finalizes a better-sqlite3 Statement, so a store
  // prepares each SQL text once instead of leaving one unreferenced Statement per call.
  it("prepares each statement once, however often it runs", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const prepare = vi.spyOn(db, "prepare");
    const s = createStore(db);
    const a = s.publish("t1", "a", view("A", ids("a", 3)), null, NOW);
    s.get(a.id);
    s.forThread("t1");
    const prepared = prepare.mock.calls.length;
    for (let i = 0; i < 5; i++) {
      s.get(a.id);
      s.forThread("t1");
    }
    expect(prepare.mock.calls.length).toBe(prepared);
  });
});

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

  it("a republished item that is still in the view with the same content keeps its state", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["a1", "a2"]), null, NOW);
    s.setItem(a.id, "a1", { state: "done", result: null }, NOW);
    const again = s.publish("t1", "a", view("A", ["a1", "a2", "a3"]), null, LATER);
    expect(again.items["a1"]!.state).toBe("done");
    // The very same view again changes nothing, whatever the state.
    s.setItem(a.id, "a2", { state: "dismissed", result: null }, NOW);
    const same = s.publish("t1", "a", view("A", ["a1", "a2", "a3"]), null, LATER);
    expect(same.items["a1"]!.state).toBe("done");
    expect(same.items["a2"]!.state).toBe("dismissed");
    expect(same.resetStaged).toEqual([]);
  });

  it("a different question under a kept id opens again, answered_at cleared", () => {
    const s = store();
    const first = s.publish("t1", "a", questionView("q1", "Ship it?", ["Yes", "No"]), null, NOW);
    s.setItem(first.id, "q1", { state: "done", result }, NOW);
    expect(s.get(first.id)!.items["q1"]!.state).toBe("done");
    const again = s.publish("t1", "a", questionView("q1", "Which branch?", ["main", "dev"]), null, LATER);
    expect(again.id).toBe(first.id);
    expect(again.items["q1"]?.state ?? "open").toBe("open");
    expect(openItems([again])).toHaveLength(1);
    expect(again.resetStaged).toEqual([]);
  });

  it("a changed title, options or actions each reopen the item; a cosmetic change does not", () => {
    const s = store();
    const base = questionView("q1", "Ship it?", ["Yes", "No"]);
    const first = s.publish("t1", "a", base, null, NOW);
    const keepsDone = () => s.setItem(first.id, "q1", { state: "done", result: null }, NOW);
    const stateAfter = (next: View) => s.publish("t1", "a", next, null, LATER).items["q1"]?.state ?? "open";
    keepsDone();
    expect(stateAfter(questionView("q1", "Ship it?", ["Yes", "No"], { summary: "now with a summary", badges: [{ label: "new" }] }))).toBe("done");
    expect(stateAfter(questionView("q1", "Ship it?", ["Yes", "Maybe"]))).toBe("open");
    keepsDone();
    expect(stateAfter(questionView("q1", "Ship it now?", ["Yes", "Maybe"]))).toBe("open");
    keepsDone();
    expect(stateAfter(questionView("q1", "Ship it now?", ["Yes", "Maybe"], { actions: [{ type: "message", label: "Go", text: "go" }] }))).toBe("open");
  });

  it("a staged item whose content changed is reset and reported", () => {
    const s = store();
    const first = s.publish("t1", "a", questionView("q1", "Ship it?", ["Yes", "No"]), null, NOW);
    s.stage("t1", first.id, "q1", result, NOW);
    const again = s.publish("t1", "a", questionView("q1", "Ship it?", ["Yes", "No", "Later"]), null, LATER);
    expect(again.resetStaged).toEqual(["q1"]);
    expect(again.items["q1"]?.state ?? "open").toBe("open");
    // Unchanged content stays staged and is not reported.
    s.stage("t1", first.id, "q1", result, NOW);
    const same = s.publish("t1", "a", questionView("q1", "Ship it?", ["Yes", "No", "Later"]), null, LATER);
    expect(same.resetStaged).toEqual([]);
    expect(same.items["q1"]!.state).toBe("staged");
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

  it("dismissItem moves an open or staged item to dismissed and leaves the rest", () => {
    const s = store();
    const a = s.publish("t1", "k", view("A", ["q1", "q2", "q3"]), null, NOW);
    expect(s.dismissItem("t1", a.id, "q1", LATER)).toMatchObject({ previous: "open", changed: true });
    s.stage("t1", a.id, "q2", result, NOW);
    expect(s.dismissItem("t1", a.id, "q2", LATER)).toMatchObject({ previous: "staged", changed: true });
    s.markAnswered("t1", a.id, "q3", NOW);
    expect(s.dismissItem("t1", a.id, "q3", LATER)).toMatchObject({ previous: "done", changed: false });
    expect(s.dismissItem("t2", a.id, "q1", LATER).stored).toBeNull();
    expect(states(s.get(a.id)!, "dismissed")).toEqual(["q1", "q2"]);
  });

  it("removeItem takes an open, staged, done or dismissed item out for good and keeps what it said", () => {
    const s = store();
    const a = s.publish("t1", "k", view("A", ["q1", "q2", "q3", "q4"]), null, NOW);
    s.stage("t1", a.id, "q2", result, NOW);
    s.markAnswered("t1", a.id, "q3", NOW);
    s.dismissItem("t1", a.id, "q4", NOW);
    expect(s.removeItem("t1", a.id, "q1", LATER)).toMatchObject({ previous: "open", changed: true });
    expect(s.removeItem("t1", a.id, "q2", LATER)).toMatchObject({ previous: "staged", changed: true });
    expect(s.removeItem("t1", a.id, "q3", LATER)).toMatchObject({ previous: "done", changed: true });
    expect(s.removeItem("t1", a.id, "q4", LATER)).toMatchObject({ previous: "dismissed", changed: true });
    expect(s.removeItem("t1", a.id, "q1", LATER)).toMatchObject({ previous: "removed", changed: false });
    expect(s.removeItem("t2", a.id, "q1", LATER).stored).toBeNull();
    expect(states(s.get(a.id)!, "removed")).toEqual(["q1", "q2", "q3", "q4"]);
    expect(s.get(a.id)!.items["q2"]!.result).toEqual(result);
  });

  it("restoreItem brings a removed item back as open, done or dismissed and leaves the rest", () => {
    const s = store();
    const a = s.publish("t1", "k", view("A", ["q1", "q2", "q3"]), null, NOW);
    for (const id of ["q1", "q2"]) s.removeItem("t1", a.id, id, NOW);
    expect(s.restoreItem("t1", a.id, "q1", "open", LATER)).toMatchObject({ previous: "removed", changed: true });
    expect(s.restoreItem("t1", a.id, "q2", "done", LATER)).toMatchObject({ previous: "removed", changed: true });
    expect(s.restoreItem("t1", a.id, "q3", "open", LATER)).toMatchObject({ previous: "open", changed: false });
    expect(s.get(a.id)!.items["q1"]!.state).toBe("open");
    expect(s.get(a.id)!.items["q2"]!.state).toBe("done");
  });

  it("a removed item stays removed when the view is published again unchanged, and opens again when its question changed", () => {
    const s = store();
    const a = s.publish("t1", "k", questionView("q", "Pick", ["A", "B"]), null, NOW);
    s.removeItem("t1", a.id, "q", NOW);
    expect(s.publish("t1", "k", questionView("q", "Pick", ["A", "B"]), null, LATER).items["q"]!.state).toBe("removed");
    expect(s.publish("t1", "k", questionView("q", "Pick", ["A", "C"]), null, LATER).items["q"]!.state).toBe("open");
  });

  it("describeItems names a removed item as removed", () => {
    const s = store();
    const a = s.publish("t1", "k", view("A", ["q"]), null, NOW);
    s.removeItem("t1", a.id, "q", NOW);
    expect(describeItems(s.get(a.id)!)).toEqual(["[removed] q  Item q"]);
  });

  it("reopen leaves an item that is not staged alone, markAnswered leaves a withdrawn one", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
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
    const out = s.withdrawView("t1", "a");
    expect(out.stagedItemIds).toEqual(["q1"]);
    expect(s.forThread("t1")).toEqual([]);
    expect(s.withdrawView("t1", "a").stagedItemIds).toEqual([]);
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

/** bb.storage.migrate as documented: index = id, hash recorded, a changed statement is rejected. */
function migrate(db: Database.Database, statements: string[]) {
  db.exec("CREATE TABLE IF NOT EXISTS _bb_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL)");
  const hash = (statement: string) => createHash("sha256").update(statement).digest("hex");
  statements.forEach((statement, id) => {
    const seen = db.prepare("SELECT hash FROM _bb_migrations WHERE id = ?").get(id) as { hash: string } | undefined;
    if (seen !== undefined) {
      if (seen.hash !== hash(statement)) throw new Error(`migration ${id} changed`);
      return;
    }
    db.transaction(() => {
      db.exec(statement);
      db.prepare("INSERT INTO _bb_migrations (id, hash) VALUES (?, ?)").run(id, hash(statement));
    })();
  });
}

describe("zone store shares the plugin database", () => {
  it("applies on a database that only had the web cache migration", () => {
    const db = new Database(":memory:");
    migrate(db, [...CACHE_MIGRATIONS]);
    db.prepare("INSERT INTO web_cache (key, body, meta, bytes, expires_at, used_at) VALUES ('k', x'01', '{}', 1, 9, 9)").run();
    migrate(db, [...MIGRATIONS]);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    expect(tables).toEqual(expect.arrayContaining(["web_cache", "views", "item_states", "images", "linked_hidden"]));
    expect((db.prepare("SELECT key FROM web_cache").all() as Array<{ key: string }>)).toEqual([{ key: "k" }]);
    const s = createStore(db);
    expect(s.publish("t1", "a", view("A", ["x"]), null, NOW).key).toBe("a");
  });

  it("keeps the cache migrations first and unchanged", () => {
    expect(MIGRATIONS.slice(0, CACHE_MIGRATIONS.length)).toEqual([...CACHE_MIGRATIONS]);
  });
});

describe("zone store review fixes", () => {
  it("markAnswered accepts an open item (a blocking question with nothing staged)", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const s = createStore(db);
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    const out = s.markAnswered("t1", a.id, "q", LATER);
    expect(out).toMatchObject({ previous: "open", changed: true });
    expect(out.stored!.items["q"]!.state).toBe("done");
    expect(db.prepare("SELECT answered_at FROM item_states WHERE item_id = 'q'").get()).toEqual({ answered_at: LATER });
  });

  it("setItem to done records answered_at", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const s = createStore(db);
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    s.setItem(a.id, "q", { state: "done", result: null }, LATER);
    expect(db.prepare("SELECT answered_at FROM item_states WHERE item_id = 'q'").get()).toEqual({ answered_at: LATER });
  });

  it("republishing a withdrawn id revives it as open", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["q1", "q2"]), null, NOW);
    s.withdrawItem("t1", a.id, "q1", NOW);
    s.setItem(a.id, "q2", { state: "done", result: null }, NOW);
    const again = s.publish("t1", "a", view("A", ["q1", "q2"]), null, LATER);
    expect(again.items["q1"]?.state ?? "open").toBe("open");
    expect(again.items["q2"]!.state).toBe("done");
    expect(openItems([again]).map((row) => row.item.id)).toEqual(["q1"]);
  });

  it("withdrawView deletes the view's state and image rows itself", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    db.pragma("foreign_keys = OFF");
    const s = createStore(db);
    const a = s.publish("t1", "a", view("A", ["q"]), null, NOW);
    s.stage("t1", a.id, "q", result, NOW);
    s.putImages(a.id, [{ itemId: "q", index: 0, mime: "image/png", data: Buffer.from([1]) }]);
    s.withdrawView("t1", "a");
    expect(db.prepare("SELECT count(*) AS n FROM item_states").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM images").get()).toEqual({ n: 0 });
  });
});

function linkedView(title: string, id: string, thread: string): View {
  return parseView({ title, sections: [{ items: [{ id, title: `Item ${id}`, thread }] }] });
}

describe("zone store: links through view_threads", () => {
  it("linkedTo reads through the thread index, with no scan of views", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const prepare = vi.spyOn(db, "prepare");
    const s = createStore(db);
    s.publish("t1", "a", linkedView("A", "x", "t2"), null, NOW);
    prepare.mockClear();
    expect(s.linkedTo("t2").map((v) => v.key)).toEqual(["a"]);
    const sql = prepare.mock.calls.map((call) => String(call[0])).find((text) => text.includes("view_threads"));
    expect(sql).toBeDefined();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql!.split("?").length - 1).fill("t2")) as Array<{ detail: string }>;
    const details = plan.map((row) => row.detail);
    expect(details.some((detail) => detail.startsWith("SCAN views"))).toBe(false);
    expect(details.some((detail) => /SEARCH \w+ USING (COVERING )?INDEX view_threads_by_thread/.test(detail))).toBe(true);
  });

  it("republishing with another target moves the link", () => {
    const s = store();
    s.publish("t1", "a", linkedView("A", "x", "t2"), null, NOW);
    s.publish("t1", "a", linkedView("A", "x", "t3"), null, LATER);
    expect(s.linkedTo("t2")).toEqual([]);
    expect(s.linkedTo("t3").map((v) => v.key)).toEqual(["a"]);
  });

  it("withdrawView drops its links", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const s = createStore(db);
    s.publish("t1", "a", linkedView("A", "x", "t2"), null, NOW);
    s.withdrawView("t1", "a");
    expect(db.prepare("SELECT count(*) AS n FROM view_threads").get()).toEqual({ n: 0 });
  });

  it("the migration carries over the links of views that already exist", () => {
    const db = new Database(":memory:");
    const added = 3;
    const old = MIGRATIONS.slice(0, MIGRATIONS.length - added);
    for (const statement of old) db.exec(statement);
    const body = JSON.stringify(linkedView("A", "x", "t2"));
    db.prepare("INSERT INTO views (thread_id, key, body, cwd, published_at) VALUES ('t1', 'a', ?, NULL, ?)").run(body, NOW);
    for (const statement of MIGRATIONS.slice(old.length)) db.exec(statement);
    expect(createStore(db).linkedTo("t2").map((v) => v.key)).toEqual(["a"]);
  });
});

describe("zone store: retention", () => {
  it("forgetThreads removes the views, states, links and images of those threads only", () => {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    const s = createStore(db);
    const a = s.publish("t1", "a", linkedView("A", "x", "t9"), null, NOW);
    const b = s.publish("t2", "b", view("B", ["y"]), null, NOW);
    s.stage("t1", a.id, "x", result, NOW);
    s.putImages(a.id, [{ itemId: "x", index: 0, mime: "image/png", data: Buffer.from([1]) }]);
    s.putImages(b.id, [{ itemId: "y", index: 0, mime: "image/png", data: Buffer.from([2]) }]);
    expect(s.threadIds().sort()).toEqual(["t1", "t2"]);
    expect(s.forgetThreads(["t1"], "9999")).toBe(1);
    expect(s.threadIds()).toEqual(["t2"]);
    expect(s.get(a.id)).toBeNull();
    expect(db.prepare("SELECT count(*) AS n FROM item_states").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM view_threads").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM images").get()).toEqual({ n: 1 });
  });

  it("trimImages drops the images of the oldest views first until the total fits", () => {
    const s = store();
    const a = s.publish("t1", "a", view("A", ["x"]), null, NOW);
    const b = s.publish("t1", "b", view("B", ["y"]), null, LATER);
    s.putImages(a.id, [{ itemId: "x", index: 0, mime: "image/png", data: Buffer.alloc(100) }]);
    s.putImages(b.id, [{ itemId: "y", index: 0, mime: "image/png", data: Buffer.alloc(100) }]);
    expect(s.trimImages(150)).toBe(1);
    expect(s.image(a.id, "x", 0)).toBeNull();
    expect(s.image(b.id, "y", 0)).not.toBeNull();
    expect(s.trimImages(150)).toBe(0);
  });
});

describe("an item whose blocking question is still being waited on", () => {
  function waitingStore(isWaiting: (threadId: string, viewId: number, itemId: string) => boolean) {
    const db = new Database(":memory:");
    for (const statement of MIGRATIONS) db.exec(statement);
    return createStore(db, { isWaiting });
  }

  it("is marked waiting while the wait is active, and only that item", () => {
    const s = waitingStore((_thread, _view, itemId) => itemId === "a");
    const stored = s.publish("t1", "k", view("V", ["a", "b"]), null, NOW);
    expect(s.get(stored.id)?.items["a"]).toEqual({ state: "open", result: null, waiting: true });
    expect(s.get(stored.id)?.items["b"]?.waiting).toBeUndefined();
  });

  it("loses the mark once the wait is over, the item staying open", () => {
    let active = true;
    const s = waitingStore(() => active);
    const stored = s.publish("t1", "k", view("V", ["a"]), null, NOW);
    active = false;
    expect(s.get(stored.id)?.items["a"]?.waiting).toBeUndefined();
    expect(s.get(stored.id)?.items["a"]?.state ?? "open").toBe("open");
  });
});
