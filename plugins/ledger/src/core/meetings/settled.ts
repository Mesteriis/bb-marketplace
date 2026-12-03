import type { QueueItemView } from "./contract.ts";

type Item = Pick<QueueItemView, "state" | "match">;
type Target = Extract<QueueItemView["match"], { kind: "matched" }>["target"];

/** A contract, a client's projects, or both; empty means every meeting. */
export interface MeetingScope { contractId?: string; projectIds?: ReadonlySet<string> }

/** Meetings with a task that still wait for the owner. A meeting without a task does not hold a close. */
export const blockingStates: readonly QueueItemView["state"][] = ["ready", "needsReview", "ambiguous"];

function inScope(target: Target, scope: MeetingScope) {
  return (scope.contractId === undefined || target.contractId === scope.contractId)
    && (!scope.projectIds || scope.projectIds.has(target.projectId));
}

/** Whether the meeting shows in a scope's queue: its task (or a candidate) is in scope; one without a task always is. */
export function meetingInScope({ match }: Item, scope: MeetingScope) {
  if (match.kind === "matched") return inScope(match.target, scope);
  if (match.kind === "ambiguous") return match.candidates.some(target => inScope(target, scope));
  return true;
}

/**
 * Meetings that hold the scope's month close: ready, needing review or with several tasks, when the task (or one
 * candidate) belongs to the scope. Meetings without a task are counted apart by `unassignedMeetings`.
 */
export function blockingMeetings(items: readonly Item[], scope: MeetingScope = {}) {
  return items.filter(item => blockingStates.includes(item.state) && item.match.kind !== "unassigned" && meetingInScope(item, scope)).length;
}

/** Meetings of the month without a task: shown for information, never blocking. */
export function unassignedMeetings(items: readonly Item[]) {
  return items.filter(item => item.state === "unassigned").length;
}
