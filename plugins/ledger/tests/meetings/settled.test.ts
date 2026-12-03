import assert from "node:assert/strict";
import { test } from "node:test";
import { blockingMeetings, meetingInScope, unassignedMeetings } from "../../src/core/meetings/settled.ts";
import type { QueueItemView } from "../../src/core/meetings/contract.ts";

const target = (contractId: string, projectId = `p-${contractId}`) => ({ projectId, contractId, taskId: "ABC-1", jira: null });
function item(state: QueueItemView["state"], match: QueueItemView["match"]): QueueItemView {
  return { eventKey: "e", eventKeys: ["e"], subjects: ["e"], meetingId: null, series: null, title: "Синтетическая встреча",
    day: "2026-11-05", startedAt: "2026-11-05T10:00:00.000Z", minutes: 30, recorded: false, state, match, entry: null };
}
const matched = (contractId: string) => ({ kind: "matched" as const, source: "issueKey" as const, target: target(contractId) });
const unassigned = { kind: "unassigned" as const };

test("закрытию мешают только готовые, на проверке и с несколькими задачами; без задачи — не мешает", () => {
  for (const state of ["ready", "needsReview"] as const) assert.equal(blockingMeetings([item(state, matched("a"))]), 1, state);
  assert.equal(blockingMeetings([item("ambiguous", { kind: "ambiguous", candidates: [target("a"), target("b")] })]), 1);
  assert.equal(blockingMeetings([item("unassigned", unassigned)]), 0);
  for (const state of ["submitted", "skipped", "cancelled", "upcoming", "recordingUnavailable"] as const) {
    assert.equal(blockingMeetings([item(state, matched("a"))]), 0, state);
  }
});

test("договору мешают только его встречи; без задачи считаются справочно", () => {
  const items = [
    item("ready", matched("a")), item("needsReview", matched("b")),
    item("ambiguous", { kind: "ambiguous", candidates: [target("b"), target("c")] }),
    item("ambiguous", { kind: "ambiguous", candidates: [target("a"), target("c")] }),
    item("unassigned", unassigned), item("unassigned", unassigned), item("skipped", unassigned),
  ];
  assert.equal(blockingMeetings(items), 4);
  assert.equal(blockingMeetings(items, { contractId: "a" }), 2);
  assert.equal(blockingMeetings(items, { contractId: "b" }), 2);
  assert.equal(blockingMeetings(items, { contractId: "z" }), 0);
  assert.equal(unassignedMeetings(items), 2);
});

test("очередь клиента: его встречи и встречи без задачи", () => {
  const scope = { projectIds: new Set(["p-a"]) };
  assert.equal(meetingInScope(item("ready", matched("a")), scope), true);
  assert.equal(meetingInScope(item("ready", matched("b")), scope), false);
  assert.equal(meetingInScope(item("ambiguous", { kind: "ambiguous", candidates: [target("b"), target("a")] }), scope), true);
  assert.equal(meetingInScope(item("ambiguous", { kind: "ambiguous", candidates: [target("b"), target("c")] }), scope), false);
  assert.equal(meetingInScope(item("unassigned", unassigned), scope), true);
  assert.equal(meetingInScope(item("ready", matched("b")), {}), true);
  assert.equal(blockingMeetings([item("ready", matched("a")), item("ready", matched("b"))], scope), 1);
});
