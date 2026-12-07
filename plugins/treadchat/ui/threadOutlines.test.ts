// @vitest-environment jsdom
// ThreadOutlines against a faked SDK: listeners hear of an outline only when
// it differs from the one held.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import { ThreadOutlines } from "./useSuperseded";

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
