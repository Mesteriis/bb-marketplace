import { describe, expect, it } from "vitest";
import { itemOpenRoute } from "./open-route";

const base = { targetId: "X-1" };

describe("itemOpenRoute", () => {
  it("external thread record without href goes to the thread, no attention clear", () => {
    expect(
      itemOpenRoute({ ...base, source: "external", targetKind: "thread", targetId: "thr_1" }),
    ).toEqual({ kind: "thread", threadId: "thr_1", clearAttention: false });
  });
  it("external record with href opens href, no attention clear", () => {
    expect(
      itemOpenRoute({ ...base, source: "external", targetKind: "thread", href: "/plugins/a/b" }),
    ).toEqual({ kind: "href", href: "/plugins/a/b", clearAttention: false });
  });
  it("built-in thread record clears attention and opens the thread", () => {
    expect(
      itemOpenRoute({ ...base, source: "thread", targetKind: "thread", targetId: "thr_2" }),
    ).toEqual({ kind: "thread", threadId: "thr_2", clearAttention: true });
  });
  it("task records open the Tasks Pro task", () => {
    expect(itemOpenRoute({ ...base, source: "assigned_task", targetKind: "task" })).toEqual({
      kind: "task",
      taskKey: "X-1",
    });
    expect(itemOpenRoute({ ...base, source: "external", targetKind: "task" })).toEqual({
      kind: "task",
      taskKey: "X-1",
    });
  });
});
