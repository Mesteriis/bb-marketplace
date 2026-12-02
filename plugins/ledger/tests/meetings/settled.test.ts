import assert from "node:assert/strict";
import { test } from "node:test";
import { unsettledMeetings } from "../../src/core/meetings/settled.ts";
import type { QueueItemView } from "../../src/core/meetings/contract.ts";

const target = (contractId: string) => ({ projectId: "p", contractId, taskId: "ABC-1", jira: null });
function item(state: QueueItemView["state"], match: QueueItemView["match"]): QueueItemView {
  return { eventKey: "e", eventKeys: ["e"], subjects: ["e"], meetingId: null, series: null, title: "Синтетическая встреча",
    day: "2026-11-05", startedAt: "2026-11-05T10:00:00.000Z", minutes: 30, recorded: false, state, match, entry: null };
}
const matched = (contractId: string) => ({ kind: "matched" as const, source: "issueKey" as const, target: target(contractId) });

test("встречи разобраны: мешают только готовые, без задачи, с несколькими задачами и на проверке", () => {
  for (const state of ["ready", "needsReview"] as const) assert.equal(unsettledMeetings([item(state, matched("a"))]), 1, state);
  assert.equal(unsettledMeetings([item("unassigned", { kind: "unassigned" })]), 1);
  assert.equal(unsettledMeetings([item("ambiguous", { kind: "ambiguous", candidates: [target("a"), target("b")] })]), 1);
  for (const state of ["submitted", "skipped", "cancelled", "upcoming", "recordingUnavailable"] as const) {
    assert.equal(unsettledMeetings([item(state, matched("a"))]), 0, state);
  }
});

test("для договора не считаются встречи, найденные по другому договору", () => {
  const items = [
    item("ready", matched("a")), item("needsReview", matched("b")),
    item("ambiguous", { kind: "ambiguous", candidates: [target("b"), target("c")] }),
    item("ambiguous", { kind: "ambiguous", candidates: [target("a"), target("c")] }),
    item("unassigned", { kind: "unassigned" }),
  ];
  assert.equal(unsettledMeetings(items), 5);
  assert.equal(unsettledMeetings(items, "a"), 3);
  assert.equal(unsettledMeetings(items, "b"), 3);
  assert.equal(unsettledMeetings(items, "z"), 1);
});
