import type { QueueItemView } from "./contract.ts";

/** Meetings that still need the owner: written, skipped, cancelled, upcoming and unreadable ones do not. */
export const unsettledStates: readonly QueueItemView["state"][] = ["ready", "unassigned", "ambiguous", "needsReview"];

/**
 * How many meetings of the month still wait for the owner. For a contract, meetings found for another
 * contract do not count; a meeting without a task, or with a candidate of this contract, does.
 */
export function unsettledMeetings(items: readonly Pick<QueueItemView, "state" | "match">[], contractId?: string) {
  return items.filter(({ state, match }) => {
    if (!unsettledStates.includes(state)) return false;
    if (contractId === undefined) return true;
    if (match.kind === "matched") return match.target.contractId === contractId;
    if (match.kind === "ambiguous") return match.candidates.some(target => target.contractId === contractId);
    return true;
  }).length;
}
