// What the owner sees of a finding: its place (queue or decided), its mode by legal status, the money only where the
// status allows it, and the actions the status allows. A snoozed finding returns to the queue after its day — by
// reading, nothing is written.
import type { Finding, FindingState } from "./model.ts";
import { actionsFor, modeOf, type RadarAction, type RulePath } from "./status.ts";

export type OwnerView = { queued: boolean; state: FindingState; mode: string; moneyShown: boolean; actions: RadarAction[] };

export function ownerView(finding: Finding, path: RulePath, today: string): OwnerView {
  const awake = finding.state === "snoozed" && finding.snoozedUntil !== null && finding.snoozedUntil <= today;
  const state = awake ? "verified" : finding.state;
  return { queued: state === "verified", state, mode: modeOf(finding.legal), moneyShown: finding.legal.status !== "bill",
    actions: actionsFor(finding.legal, path, state, finding.versions.filter(row => !row.ended).map(row => row.role)) };
}
