import { expect, test } from "vitest";
import { findCachedWindow, rememberWindow, ViewerSession } from "./viewer-session.ts";
import type { ViewerBlock } from "./viewer-document.ts";

test("a million-block document retains only its four most recently used windows", () => {
  const cache = new Map<string, ViewerBlock[]>();
  for (let from = 0; from < 1_000_000; from += 500) {
    const blocks: ViewerBlock[] = Array.from({ length: 500 }, (_, index) => ({
      kind: "text", firstLine: from + index + 1, lines: ["line"],
    }));
    rememberWindow(cache, from, 500, blocks);
    expect(cache.size).toBeLessThanOrEqual(4);
  }
  expect(findCachedWindow(cache, 0, 500)).toBeUndefined();
  expect(findCachedWindow(cache, 999_500, 500)).toHaveLength(500);
  expect(findCachedWindow(cache, 999_500, 500)?.at(-1)).toEqual({
    kind: "text", firstLine: 1_000_000, lines: ["line"],
  });
});

test("a document window rejects a changed total or a mismatched document id", async () => {
  const session = new ViewerSession({ docId: "view", total: 1000000, blocks: [] }, "1000");
  await expect(session.window(500, 500, async () => ({
    docId: "view", total: 1000001, blocks: [{ kind: "message", tone: "info", text: "line" }],
  }))).rejects.toThrow("Window total changed");
  await expect(session.window(500, 500, async () => ({
    docId: "different", total: 1000000, blocks: [{ kind: "message", tone: "info", text: "line" }],
  }))).rejects.toThrow("Window document id mismatch");
});

test("an unknown total accepts short windows up to the empty end window", async () => {
  const session = new ViewerSession({ docId: "view", blocks: [] }, "1000");
  await expect(session.window(0, 500, async () => ({
    docId: "view", blocks: [{ kind: "message", tone: "info", text: "line" }],
  }))).resolves.toEqual({ from: 0, total: undefined, window: [{ kind: "message", tone: "info", text: "line" }] });
  await expect(session.window(1, 500, async () => ({
    docId: "view", blocks: [],
  }))).resolves.toEqual({ from: 1, total: undefined, window: [] });
});
