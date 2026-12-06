import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATIONS } from "./sqlite-store.ts";
import { createStateStore } from "./state-store.ts";

it("stores a value per key and overwrites it", () => {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) db.exec(migration);
  const state = createStateStore(db);
  expect(state.get("feed.seenAt")).toBeNull();
  state.set("feed.seenAt", "2026-12-01T00:00:00.000Z");
  state.set("other", "x");
  state.set("feed.seenAt", "2026-12-02T00:00:00.000Z");
  expect(state.get("feed.seenAt")).toBe("2026-12-02T00:00:00.000Z");
  expect(state.get("other")).toBe("x");
});
