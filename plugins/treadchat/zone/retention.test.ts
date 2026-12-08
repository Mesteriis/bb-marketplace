import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "../storage";
import { MAX_STORED_IMAGE_BYTES, existingThreads, pruneZone } from "./retention.js";
import { parseView } from "./schema.js";
import { pinSqliteStatements } from "./sqlite-gc-guard.js";
import { createStore } from "./store.js";

// Many throwaway databases: keep their Statements reachable, see the guard.
pinSqliteStatements();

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

  it("reports a failed lookup and keeps the batches already handled", async () => {
    const s = store();
    for (let i = 0; i < 250; i++) s.publish(`t${i}`, "a", view("x"), null, NOW);
    let calls = 0;
    const result = await pruneZone(s, async (ids) => {
      if (++calls === 2) throw new Error("host down");
      return new Set<string>();
    });
    expect(result.forgotten).toBe(200);
    expect(result.error).toBe("Error: host down");
    expect(s.threadIds()).toHaveLength(50);
  });

  it("leaves a view published after the pass began, as when a thread was unarchived meanwhile", async () => {
    const s = store();
    s.publish("t1", "old", view("x"), null, "2026-12-07T10:00:00.000Z");
    const result = await pruneZone(
      s,
      async () => {
        s.publish("t1", "fresh", view("y"), null, "2026-12-08T10:00:00.000Z");
        return new Set<string>();
      },
      MAX_STORED_IMAGE_BYTES,
      "2026-12-08T09:00:00.000Z",
    );
    expect(result.forgotten).toBe(1);
    expect(s.forThread("t1").map((v) => v.key)).toEqual(["fresh"]);
  });
});

describe("which threads keep their zone data", () => {
  it("an archived thread keeps its views: only a deleted thread loses them", async () => {
    const calls: unknown[] = [];
    // BB leaves deleted ids out; an archived thread is still listed when no archived filter is set.
    const list = async (args: { threadIds: readonly string[] } & Record<string, unknown>) => {
      calls.push(args);
      return [{ id: "thr_live" }, { id: "thr_archived" }];
    };
    const live = await existingThreads(list)(["thr_live", "thr_archived", "thr_deleted"]);
    expect([...live].sort()).toEqual(["thr_archived", "thr_live"]);
    expect(calls).toEqual([{ threadIds: ["thr_live", "thr_archived", "thr_deleted"], includeHidden: true, limit: 3 }]);
  });
});
