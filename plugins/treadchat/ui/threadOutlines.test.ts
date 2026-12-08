// @vitest-environment jsdom
// ThreadOutlines against a faked SDK: listeners hear of an outline only when
// it differs from the one held.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { ThreadOutlines } from "./useSuperseded";

// Counts what the outline costs: one OutlineIndex per outline, and hasLaterUserMessage (a walk of the whole outline) per call.
const counts = vi.hoisted(() => ({ walks: 0, indexes: 0 }));
vi.mock("./supersession", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./supersession")>();
  return {
    ...actual,
    hasLaterUserMessage: (...args: Parameters<typeof actual.hasLaterUserMessage>) => {
      counts.walks++;
      return actual.hasLaterUserMessage(...args);
    },
    OutlineIndex: class extends actual.OutlineIndex {
      constructor(items: ConstructorParameters<typeof actual.OutlineIndex>[0]) {
        super(items);
        counts.indexes++;
      }
    },
  };
});

type Item = { id: string; role: string };
const U1: Item = { id: "u1", role: "user" };
const A1: Item = { id: "a1", role: "assistant" };
const U2: Item = { id: "u2", role: "user" };

function setup(...responses: Item[][]) {
  const queue = [...responses];
  let changed: () => void = () => undefined;
  const sdk = {
    subscribe: ({ event, callback }: { event: string; callback: (arg: unknown) => void }) => {
      if (event === "thread:changed") changed = () => callback({ changes: ["history-rewritten"] });
      return () => undefined;
    },
    threads: {
      conversationOutline: vi.fn(async () => ({ items: queue.shift() ?? [] })),
    },
  } as unknown as PluginBrowserBbSdk;
  const outlines = new ThreadOutlines(sdk);
  const listener = vi.fn();
  outlines.listen("thr", listener);
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** A thread event, then the delayed re-read it causes. */
  const reread = () => {
    changed();
    return vi.advanceTimersByTimeAsync(200);
  };
  return { outlines, listener, settle, reread };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("ThreadOutlines notifications", () => {
  it("identical outline does not notify", async () => {
    const { outlines, listener, settle, reread } = setup([U1, A1], [U1, A1]);
    await settle();
    const first = outlines.items("thr");
    expect(listener).toHaveBeenCalledTimes(1);
    await reread();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(outlines.items("thr")).toBe(first);
  });

  it("changed role notifies", async () => {
    const { outlines, listener, settle, reread } = setup([U1, A1], [U1, { id: "a1", role: "user" }]);
    await settle();
    await reread();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(outlines.items("thr")?.[1]?.role).toBe("user");
  });

  it("added item notifies", async () => {
    const { outlines, listener, settle, reread } = setup([U1, A1], [U1, A1, U2]);
    await settle();
    await reread();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(outlines.items("thr")).toHaveLength(3);
  });

  it("removed item notifies", async () => {
    const { outlines, listener, settle, reread } = setup([U1, A1, U2], [U1, A1]);
    await settle();
    await reread();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(outlines.items("thr")).toHaveLength(2);
  });

  it("reordered items notify", async () => {
    const { outlines, listener, settle, reread } = setup([U1, A1], [A1, U1]);
    await settle();
    await reread();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(outlines.items("thr")?.map((item) => item.id)).toEqual(["a1", "u1"]);
  });

  it("first outline notifies", async () => {
    const { outlines, listener, settle } = setup([U1]);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(outlines.items("thr")).toEqual([U1]);
  });

  it("first outline notifies even when empty", async () => {
    const { outlines, listener, settle } = setup([]);
    await settle();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(outlines.items("thr")).toEqual([]);
  });
});

describe("ThreadOutlines verdicts for many blocks", () => {
  /** 40 assistant replies, each after a user message, then the outline grows by a user message. */
  const pairs = (count: number): Item[] => Array.from({ length: count }, (_, i) => [{ id: `thr:user-seed:${i * 2 + 1}`, role: "user" }, { id: `thr:assistant:${i}`, role: "assistant" }] as Item[]).flat();

  it("an outline change is indexed once, and 40 blocks reading it walk it zero times", async () => {
    const before = pairs(40);
    const after = [...before, { id: "thr:user-seed:999", role: "user" } as Item];
    const { outlines, settle, reread } = setup(before, after);
    await settle();
    counts.walks = 0;
    counts.indexes = 0;
    for (let round = 0; round < 3; round++) for (let i = 0; i < 40; i++) outlines.verdict("thr", `thr:assistant:${i}`);
    expect(counts.walks).toBe(0);
    expect(counts.indexes).toBe(0);
    await reread();
    for (let round = 0; round < 3; round++) for (let i = 0; i < 40; i++) outlines.verdict("thr", `thr:assistant:${i}`);
    expect(counts.indexes).toBe(1);
    // The new user message answered the last reply, and the verdicts follow the new outline.
    expect(outlines.verdict("thr", "thr:assistant:39")).toBe("answered");
    expect(outlines.verdict("thr", "thr:assistant:0")).toBe("answered");
  });

  it("answers as hasLaterUserMessage does: later user, no later user, a rejected steer listed last, an unlisted reply", async () => {
    const outline: Item[] = [
      { id: "thr:user-seed:10", role: "user" },
      { id: "thr:assistant:0", role: "assistant" },
      { id: "thr:user-seed:20", role: "user" },
      { id: "thr:assistant:1", role: "assistant" },
      { id: "thr:user-seed:5", role: "user" },
    ];
    const { outlines, settle } = setup(outline);
    await settle();
    expect(outlines.verdict("thr", "thr:assistant:0")).toBe("answered");
    // The user row at the end has a sequence below one already seen: not a reply.
    expect(outlines.verdict("thr", "thr:assistant:1")).toBe("open");
    expect(outlines.verdict("thr", "thr:assistant:nested")).toBe("unlisted");
    expect(outlines.replyIndex("thr", "thr:assistant:1")).toBe(3);
    expect(outlines.replyIndex("thr", "thr:assistant:nested")).toBeNull();
    expect(outlines.verdict("nowhere", "x")).toBe("pending");
  });
});
