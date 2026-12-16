import { describe, expect, it } from "vitest";
import { readDigestEntries, readTail, toDigestEntry, toLite } from "../../src/adapters/bb/events.ts";
import type { EventRow } from "../../src/adapters/bb/events.ts";

// Rows have the shape of the SDK's ThreadEventRow; the helper only fixes the envelope.
const row = (seq: number, createdAt: number, type: string, data: Record<string, unknown>): EventRow =>
  ({ id: `e${seq}`, scope: { kind: "thread" }, threadId: "thr_x", seq, createdAt, type, data }) as unknown as EventRow;

describe("toLite", () => {
  it("maps a stream-disconnected provider error", () => {
    const event = row(9926, 1_700_000_000_000, "provider/error", {
      message: "stream closed before response.completed",
      providerThreadId: "p",
      errorInfo: { category: "stream-disconnected", httpStatusCode: null, providerCode: null },
    });
    expect(toLite(event)).toEqual({
      seq: 9926,
      type: "provider/error",
      createdAt: 1_700_000_000_000,
      errorCategory: "stream-disconnected",
    });
  });

  it("maps turn completion status and context usage", () => {
    expect(toLite(row(10, 5, "turn/completed", { status: "failed", providerThreadId: null }))).toEqual({
      seq: 10,
      type: "turn/completed",
      createdAt: 5,
      turnStatus: "failed",
    });
    const usage = row(11, 6, "thread/contextWindowUsage/updated", {
      providerThreadId: "p",
      contextWindowUsage: { estimated: false, modelContextWindow: 258400, usedTokens: 201240 },
    });
    expect(toLite(usage)).toEqual({
      seq: 11,
      type: "thread/contextWindowUsage/updated",
      createdAt: 6,
      usedTokens: 201240,
      windowTokens: 258400,
    });
  });

  it("does not count the user's own message as the first item of a turn", () => {
    const event = row(7, 8, "item/started", {
      providerThreadId: "p",
      item: { type: "userMessage", id: "u1", content: [{ type: "text", text: "привет" }] },
    });
    expect(toLite(event)).toBeNull();
  });

  it("falls back to the snapshot when the top-level numbers are null", () => {
    const usage = row(12, 7, "thread/contextWindowUsage/updated", {
      providerThreadId: "p",
      contextWindowUsage: {
        estimated: true,
        modelContextWindow: null,
        usedTokens: null,
        snapshot: { contextWindowTokens: 1000, usedTokens: 400 },
      },
    });
    expect(toLite(usage)).toEqual({
      seq: 12,
      type: "thread/contextWindowUsage/updated",
      createdAt: 7,
      usedTokens: 400,
      windowTokens: 1000,
    });
  });

  it("leaves the numbers out when usage is partial", () => {
    const usage = row(13, 8, "thread/contextWindowUsage/updated", {
      providerThreadId: "p",
      contextWindowUsage: { estimated: true, modelContextWindow: 1000, usedTokens: null },
    });
    expect(toLite(usage)).toEqual({
      seq: 13,
      type: "thread/contextWindowUsage/updated",
      createdAt: 8,
      windowTokens: 1000,
    });
  });

  it("keeps plain markers of turn start, first item and compaction", () => {
    expect(toLite(row(1, 2, "turn/started", { providerThreadId: "p" }))).toEqual({
      seq: 1,
      type: "turn/started",
      createdAt: 2,
    });
    expect(toLite(row(3, 4, "item/started", { providerThreadId: "p", item: { type: "agentMessage", text: "SECRET" } }))).toEqual({
      seq: 3,
      type: "item/started",
      createdAt: 4,
    });
    expect(toLite(row(5, 6, "thread/compacted", { providerThreadId: "p" }))).toEqual({
      seq: 5,
      type: "thread/compacted",
      createdAt: 6,
    });
  });

  it("drops unrelated events", () => {
    expect(toLite(row(7, 8, "item/agentMessage/delta", { providerThreadId: "p", itemId: "i", delta: "x" }))).toBeNull();
  });
});

describe("toDigestEntry", () => {
  it("carries the command text only", () => {
    const event = row(20, 100, "item/started", {
      providerThreadId: "p",
      item: {
        type: "commandExecution",
        id: "c1",
        command: "ls",
        cwd: "/w",
        status: "completed",
        approvalStatus: null,
        aggregatedOutput: "x".repeat(1_000_000),
      },
    });
    expect(toDigestEntry(event)).toEqual({ kind: "command", createdAt: 100, text: "ls" });
  });

  it("maps user text and never carries image data", () => {
    const event = row(21, 101, "item/started", {
      providerThreadId: "p",
      item: {
        type: "userMessage",
        id: "u1",
        content: [
          { type: "text", text: "сделай это" },
          { type: "image", url: "data:image/png;base64,AAAA" },
          { type: "localImage", path: "/a/b.png" },
          { type: "localFile", path: "/a/c.txt" },
        ],
      },
    });
    expect(toDigestEntry(event)).toEqual({
      kind: "user",
      createdAt: 101,
      text: "сделай это\n[изображение]\n[изображение]\n[файл]",
    });
  });

  it("maps an agent message from a completed item", () => {
    const event = row(22, 102, "item/completed", {
      providerThreadId: "p",
      item: { type: "agentMessage", id: "a1", text: "готово" },
    });
    expect(toDigestEntry(event)).toEqual({ kind: "assistant", createdAt: 102, text: "готово" });
  });

  it("maps provider errors and failed turns", () => {
    expect(toDigestEntry(row(23, 103, "provider/error", { message: "stream closed", providerThreadId: "p" }))).toEqual({
      kind: "error",
      createdAt: 103,
      text: "stream closed",
    });
    expect(
      toDigestEntry(row(24, 104, "turn/completed", { status: "failed", providerThreadId: null, error: { message: "boom" } })),
    ).toEqual({ kind: "error", createdAt: 104, text: "boom" });
    expect(toDigestEntry(row(25, 105, "turn/completed", { status: "completed", providerThreadId: null }))).toBeNull();
  });

  it("drops everything else", () => {
    expect(toDigestEntry(row(26, 106, "item/started", { providerThreadId: "p", item: { type: "reasoning", id: "r" } }))).toBeNull();
    expect(toDigestEntry(row(27, 107, "turn/started", { providerThreadId: "p" }))).toBeNull();
  });
});

// A fake events.list over an in-memory journal: honours types, order, limit and beforeSeq.
function journal(rows: EventRow[], failAbove = Number.POSITIVE_INFINITY) {
  const requests: { limit: number; beforeSeq: number | null }[] = [];
  const sdk = {
    threads: {
      events: {
        list: async (args: { types?: readonly string[]; order?: string; limit?: string; beforeSeq?: string }) => {
          const limit = Number(args.limit);
          requests.push({ limit, beforeSeq: args.beforeSeq === undefined ? null : Number(args.beforeSeq) });
          if (limit > failAbove) throw new Error("response too large");
          const before = args.beforeSeq === undefined ? Number.POSITIVE_INFINITY : Number(args.beforeSeq);
          return rows
            .filter((r) => (args.types ?? []).includes(r.type) && r.seq < before)
            .sort((a, b) => (args.order === "desc" ? b.seq - a.seq : a.seq - b.seq))
            .slice(0, limit);
        },
      },
    },
  };
  return { sdk: sdk as never, requests };
}

describe("readTail", () => {
  it("stops after five turn starts and returns events ascending", async () => {
    const rows: EventRow[] = [];
    // seven turns, each: started, one item, completed
    for (let turn = 0; turn < 7; turn += 1) {
      const base = turn * 10;
      rows.push(row(base + 1, base + 1, "turn/started", { providerThreadId: "p" }));
      rows.push(row(base + 2, base + 2, "item/started", { providerThreadId: "p", item: { type: "reasoning", id: `i${turn}` } }));
      rows.push(row(base + 3, base + 3, "turn/completed", { status: "completed", providerThreadId: null }));
    }
    const { sdk } = journal(rows);
    const tail = await readTail(sdk, "thr_x");
    // newest five turns: seq 21..63 (turns 2..6), 15 events
    expect(tail.map((e) => e.seq)).toEqual([21, 22, 23, 31, 32, 33, 41, 42, 43, 51, 52, 53, 61, 62, 63]);
  });

  it("asks for pages of fifty, newest first, with the types filter", async () => {
    const { sdk, requests } = journal([row(1, 1, "turn/started", { providerThreadId: "p" })]);
    await readTail(sdk, "thr_x");
    expect(requests).toEqual([{ limit: 50, beforeSeq: null }]);
  });

  it("stops at four hundred events", async () => {
    const rows: EventRow[] = [];
    for (let seq = 1; seq <= 1000; seq += 1) {
      rows.push(row(seq, seq, "item/started", { providerThreadId: "p", item: { type: "reasoning", id: `i${seq}` } }));
    }
    const { sdk } = journal(rows);
    const tail = await readTail(sdk, "thr_x");
    expect(tail).toHaveLength(400);
    expect(tail[0]?.seq).toBe(601);
    expect(tail.at(-1)?.seq).toBe(1000);
  });

  it("retries a failing page with a smaller limit", async () => {
    const rows = [1, 2, 3].map((seq) => row(seq, seq, "turn/started", { providerThreadId: "p" }));
    const { sdk, requests } = journal(rows, 10);
    const tail = await readTail(sdk, "thr_x");
    expect(requests.map((r) => r.limit)).toEqual([50, 10]);
    expect(tail.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("returns what it has read when every size fails", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i + 1, i + 1, "item/started", { providerThreadId: "p", item: { type: "reasoning", id: `i${i}` } }));
    let calls = 0;
    const sdk = {
      threads: {
        events: {
          list: async (args: { limit?: string; beforeSeq?: string }) => {
            calls += 1;
            if (args.beforeSeq !== undefined) throw new Error("down");
            return rows.slice(-Number(args.limit)).reverse();
          },
        },
      },
    } as never;
    const tail = await readTail(sdk, "thr_x");
    expect(tail).toHaveLength(50);
    expect(tail[0]?.seq).toBe(11);
    expect(calls).toBe(4);
  });

  it("returns an empty list when nothing can be read", async () => {
    const sdk = { threads: { events: { list: async () => { throw new Error("down"); } } } } as never;
    expect(await readTail(sdk, "thr_x")).toEqual([]);
  });
});

describe("readDigestEntries", () => {
  it("pairs started and completed items, keeps the final agent text and returns entries ascending", async () => {
    const rows = [
      row(1, 100, "item/started", { providerThreadId: "p", item: { type: "userMessage", id: "u1", content: [{ type: "text", text: "привет" }] } }),
      row(2, 101, "item/started", { providerThreadId: "p", item: { type: "agentMessage", id: "a1", text: "при" } }),
      row(3, 102, "item/completed", { providerThreadId: "p", item: { type: "agentMessage", id: "a1", text: "привет, чем помочь" } }),
      row(4, 103, "item/started", { providerThreadId: "p", item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/w", status: "pending", approvalStatus: null } }),
      row(5, 104, "item/completed", { providerThreadId: "p", item: { type: "commandExecution", id: "c1", command: "ls", cwd: "/w", status: "completed", approvalStatus: null, aggregatedOutput: "OUTPUT" } }),
      row(6, 105, "turn/completed", { status: "failed", providerThreadId: null, error: { message: "boom" } }),
    ];
    const { sdk, requests } = journal(rows);
    expect(await readDigestEntries(sdk, "thr_x")).toEqual([
      { kind: "user", createdAt: 100, text: "привет" },
      { kind: "assistant", createdAt: 102, text: "привет, чем помочь" },
      { kind: "command", createdAt: 103, text: "ls" },
      { kind: "error", createdAt: 105, text: "boom" },
    ]);
    expect(requests[0]).toEqual({ limit: 20, beforeSeq: null });
  });

  it("keeps at most four hundred entries, the newest", async () => {
    const rows = Array.from({ length: 500 }, (_, i) =>
      row(i + 1, i + 1, "provider/error", { message: `e${i + 1}`, providerThreadId: "p" }),
    );
    const { sdk } = journal(rows);
    const entries = await readDigestEntries(sdk, "thr_x");
    expect(entries).toHaveLength(400);
    expect(entries[0]?.text).toBe("e101");
    expect(entries.at(-1)?.text).toBe("e500");
  });

  it("shrinks pages from twenty to ten to two", async () => {
    const rows = [1, 2, 3].map((seq) => row(seq, seq, "provider/error", { message: `e${seq}`, providerThreadId: "p" }));
    const { sdk, requests } = journal(rows, 2);
    const entries = await readDigestEntries(sdk, "thr_x");
    expect(requests.slice(0, 3).map((r) => r.limit)).toEqual([20, 10, 2]);
    expect(entries.map((e) => e.text)).toEqual(["e1", "e2", "e3"]);
  });
});
