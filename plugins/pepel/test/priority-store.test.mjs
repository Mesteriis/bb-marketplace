import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createPriorityStore } from "../src/adapters/bb/priority-store.ts";

function openDb() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

const putState = (db, value) =>
  db.prepare("INSERT INTO state (key, value) VALUES ('priorities', ?)").run(value);

test("a new store has no priorities and answers normal", () => {
  const store = createPriorityStore(openDb());
  assert.equal(store.get("thr_m1"), "normal");
  assert.deepEqual(store.all(), {});
});

test("set is remembered and survives a new store on the same database", () => {
  const db = openDb();
  createPriorityStore(db).set("thr_m1", "high");
  assert.equal(createPriorityStore(db).get("thr_m1"), "high");
  const store = createPriorityStore(db);
  store.set("thr_m2", "background");
  assert.deepEqual(createPriorityStore(db).all(), { thr_m1: "high", thr_m2: "background" });
});

test("setting normal removes the entry", () => {
  const db = openDb();
  const store = createPriorityStore(db);
  store.set("thr_m1", "high");
  store.set("thr_m1", "normal");
  assert.deepEqual(store.all(), {});
  assert.deepEqual(createPriorityStore(db).all(), {});
});

test("forget removes an entry and ignores an unknown one", () => {
  const db = openDb();
  const store = createPriorityStore(db);
  store.set("thr_m1", "background");
  store.forget("thr_zzz");
  store.forget("thr_m1");
  assert.deepEqual(store.all(), {});
  assert.deepEqual(createPriorityStore(db).all(), {});
});

test("garbage in state reads as empty", () => {
  const db = openDb();
  putState(db, "{oops");
  assert.deepEqual(createPriorityStore(db).all(), {});
});

test("a stored value that does not match the schema reads as empty", () => {
  const db = openDb();
  putState(db, JSON.stringify(["high"]));
  assert.deepEqual(createPriorityStore(db).all(), {});
});

test("unknown values in a valid object are dropped", () => {
  const db = openDb();
  putState(db, JSON.stringify({ thr_a: "high", thr_b: "urgent", thr_c: "normal", thr_d: "background" }));
  assert.deepEqual(createPriorityStore(db).all(), { thr_a: "high", thr_d: "background" });
});

test("reads come from memory and all() returns a copy", () => {
  const db = openDb();
  const store = createPriorityStore(db);
  store.set("thr_m1", "high");
  db.prepare("DELETE FROM state").run();
  assert.equal(store.get("thr_m1"), "high");
  const copy = store.all();
  copy.thr_m1 = "background";
  assert.equal(store.get("thr_m1"), "high");
});

test("a database write that throws leaves the answer unchanged", () => {
  const db = openDb();
  const store = createPriorityStore(db);
  store.set("thr_m1", "high");
  db.exec("DROP TABLE state");
  assert.throws(() => store.set("thr_m1", "background"));
  assert.throws(() => store.set("thr_m2", "high"));
  assert.throws(() => store.forget("thr_m1"));
  assert.equal(store.get("thr_m1"), "high");
  assert.equal(store.get("thr_m2"), "normal");
  assert.deepEqual(store.all(), { thr_m1: "high" });
});

test("names from Object.prototype are not priorities", () => {
  const store = createPriorityStore(openDb());
  assert.equal(store.get("constructor"), "normal");
  assert.equal(store.get("__proto__"), "normal");
  assert.equal(store.get("toString"), "normal");
});
