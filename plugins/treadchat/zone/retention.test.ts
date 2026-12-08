import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../storage";
import { MAX_STORED_IMAGE_BYTES, pruneZone } from "./retention.js";
import { parseView } from "./schema.js";
import { createStore } from "./store.js";

const NOW = "2026-12-07T10:00:00Z";
const view = (id: string) => parseView({ title: "V", sections: [{ items: [{ id, title: id }] }] });

function store() {
  const db = new Database(":memory:");
  for (const statement of MIGRATIONS) db.exec(statement);
  return createStore(db);
}

describe("pruneZone", () => {
  it("forgets the views of threads that are no longer live, asking in batches of 200", async () => {
    const s = store();
    for (let i = 0; i < 250; i++) s.publish(`t${i}`, "a", view("x"), null, NOW);
    const asked: number[] = [];
    const result = await pruneZone(s, async (ids) => {
      asked.push(ids.length);
      return new Set(ids.filter((id) => id === "t3" || id === "t240"));
    });
    expect(asked).toEqual([200, 50]);
    expect(result.forgotten).toBe(248);
    expect(s.threadIds().sort()).toEqual(["t240", "t3"]);
  });

  it("keeps everything when the thread lookup fails", async () => {
    const s = store();
    s.publish("t1", "a", view("x"), null, NOW);
    const result = await pruneZone(s, async () => {
      throw new Error("host down");
    });
    expect(result.forgotten).toBe(0);
    expect(s.threadIds()).toEqual(["t1"]);
  });

  it("trims images to the 200 MB cap", async () => {
    expect(MAX_STORED_IMAGE_BYTES).toBe(200 * 1024 * 1024);
    const s = store();
    const a = s.publish("t1", "a", view("x"), null, NOW);
    s.putImages(a.id, [{ itemId: "x", index: 0, mime: "image/png", data: Buffer.alloc(10) }]);
    const result = await pruneZone(s, async (ids) => new Set(ids), 5);
    expect(result.trimmed).toBe(1);
    expect(s.image(a.id, "x", 0)).toBeNull();
  });
});
