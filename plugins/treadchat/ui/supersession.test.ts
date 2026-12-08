import { describe, expect, it } from "vitest";
import { affectsConversation, hasLaterUserMessage, OutlineIndex, sameOutline, type OutlineItem } from "./supersession";

// Ids as BB's conversation outline and timeline rows write them.
const ASK = "thr_a:assistant:kind:assistant|turn:t12|parent:root|item:i20";
const LATEST = "thr_a:assistant:kind:assistant|turn:t20|parent:root|item:i38";
const OUTLINE: readonly OutlineItem[] = [
  { id: "thr_a:user-seed:1", role: "user" },
  { id: ASK, role: "assistant" },
  { id: "thr_a:user-seed:40", role: "user" },
  { id: LATEST, role: "assistant" },
];

describe("hasLaterUserMessage", () => {
  it("is true for a reply the user has answered since", () => {
    expect(hasLaterUserMessage(OUTLINE, ASK)).toBe(true);
  });

  it("is false while the reply is the latest exchange", () => {
    expect(hasLaterUserMessage(OUTLINE, LATEST)).toBe(false);
  });

  it("ignores later assistant messages of the same turn", () => {
    const outline: OutlineItem[] = [
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "a2", role: "assistant" },
    ];
    expect(hasLaterUserMessage(outline, "a1")).toBe(false);
  });

  it("does not count user messages before the reply", () => {
    expect(hasLaterUserMessage([{ id: "u1", role: "user" }, { id: "a1", role: "assistant" }], "a1")).toBe(false);
  });

  it("ignores a user row listed out of sequence, like BB's rejected steer at the end", () => {
    const stale: OutlineItem = { id: "thr_a:user-seed:30", role: "user" };
    expect(hasLaterUserMessage([...OUTLINE, stale], LATEST)).toBe(false);
    expect(hasLaterUserMessage([...OUTLINE, stale, { id: "thr_a:user-seed:50", role: "user" }], LATEST)).toBe(true);
  });

  it("is unknown when the outline is not loaded or lacks the reply", () => {
    expect(hasLaterUserMessage(null, ASK)).toBeNull();
    expect(hasLaterUserMessage(OUTLINE, "thr_a:assistant:nested")).toBeNull();
  });
});

describe("affectsConversation", () => {
  const appended = (...eventTypes: string[]) => ({ changes: ["events-appended"], metadata: { eventTypes } });

  it("re-reads when a user message is requested or accepted", () => {
    expect(affectsConversation(appended("client/turn/requested"))).toBe(true);
    expect(affectsConversation(appended("item/agentMessage/delta", "turn/input/accepted"))).toBe(true);
  });

  it("skips streaming and tool progress", () => {
    expect(affectsConversation(appended("item/agentMessage/delta"))).toBe(false);
    expect(affectsConversation(appended("item/started", "item/completed", "thread/tokenUsage/updated"))).toBe(false);
  });

  it("re-reads appends of unknown events and rewritten history", () => {
    expect(affectsConversation({ changes: ["events-appended"] })).toBe(true);
    expect(affectsConversation({ changes: ["history-rewritten"] })).toBe(true);
  });

  it("skips changes that leave the messages alone", () => {
    expect(affectsConversation({ changes: ["status-changed", "title-changed", "read-state-changed"] })).toBe(false);
  });
});

describe("sameOutline", () => {
  it("compares ids and roles in order", () => {
    expect(sameOutline(OUTLINE, [...OUTLINE])).toBe(true);
    expect(sameOutline(OUTLINE, OUTLINE.slice(1))).toBe(false);
    expect(sameOutline(OUTLINE, [OUTLINE[1]!, OUTLINE[0]!, ...OUTLINE.slice(2)])).toBe(false);
    expect(sameOutline([{ id: "a", role: "user" }], [{ id: "a", role: "assistant" }])).toBe(false);
    expect(sameOutline([], [])).toBe(true);
  });
});

describe("OutlineIndex agrees with the walk it replaces", () => {
  /** The walk as it was written before the index: the reference for every question. */
  function walk(items: readonly OutlineItem[], anchorId: string): boolean | null {
    const anchor = items.findIndex((item) => item.id === anchorId);
    if (anchor === -1) return null;
    let highest = -1;
    for (const [index, item] of items.entries()) {
      if (item.role !== "user") continue;
      const match = /:user-seed:(\d+)$/.exec(item.id);
      const seq = match === null ? null : Number(match[1]);
      if (seq !== null && seq < highest) continue;
      if (index > anchor) return true;
      if (seq !== null) highest = seq;
    }
    return false;
  }

  it("for 400 outlines of mixed rows, sequences out of order and unnumbered user rows", () => {
    let state = 12345;
    const next = (limit: number) => ((state = (state * 1103515245 + 12345) % 2147483648), state % limit);
    for (let round = 0; round < 400; round++) {
      const items: OutlineItem[] = Array.from({ length: 1 + next(9) }, (_, i) => {
        const kind = next(4);
        if (kind === 0) return { id: `m${i}`, role: "assistant" as const };
        if (kind === 1) return { id: `m${i}`, role: "user" as const };
        return { id: `m${i}:user-seed:${next(12)}`, role: "user" as const };
      }).map((item, i) => (item.role === "assistant" ? { id: `a${i}`, role: item.role } : item));
      const index = new OutlineIndex(items);
      for (const item of [...items, { id: "absent", role: "assistant" as const }]) {
        expect(index.hasLaterUser(item.id), JSON.stringify([items, item.id])).toBe(walk(items, item.id));
      }
    }
  });
});
