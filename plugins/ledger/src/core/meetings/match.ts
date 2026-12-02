import type { ResolveTarget, Target } from "../time/contract.ts";

/** MacTower's issue-key expression: a project key and a number without a leading zero. */
const issueKeyPattern = /(?<![A-Z0-9])[A-Z][A-Z0-9_]{1,19}-[1-9][0-9]{0,9}(?![0-9])/g;
const googleOccurrence = /_\d{8}T\d{6}Z$/;

export const googlePrefix = "gcal:";

/**
 * The series of a calendar event, from its Meetings key: the ICS UID before
 * the last `#`, or a Google event id without its `_YYYYMMDDTHHMMSSZ`
 * occurrence suffix. Keys without that shape have no series.
 */
export function seriesOf(key: string): string | null {
  if (key.startsWith(googlePrefix)) return googleOccurrence.test(key) ? key.replace(googleOccurrence, "") : null;
  const hash = key.lastIndexOf("#");
  return hash > 0 ? key.slice(0, hash) : null;
}

function compareKeys(left: string, right: string) {
  const [leftProject, leftNumber] = left.split("-");
  const [rightProject, rightNumber] = right.split("-");
  if (leftProject !== rightProject) return leftProject < rightProject ? -1 : 1;
  return Number(leftNumber) - Number(rightNumber);
}

/** Distinct issue keys mentioned in a meeting title, in ascending order. */
export function issueKeys(title: string): string[] {
  return [...new Set(title.match(issueKeyPattern) ?? [])].sort(compareKeys);
}

export type Binding = { taskId: string; projectId: string; contractId: string | null };
export type TaskMatch =
  | { kind: "matched"; source: "manual" | "series" | "issueKey"; target: Target }
  | { kind: "ambiguous"; candidates: Target[] }
  | { kind: "unassigned" };

function compareTargets(left: Target, right: Target) {
  return compareKeys(left.taskId, right.taskId) || left.projectId.localeCompare(right.projectId)
    || left.contractId.localeCompare(right.contractId);
}

function settle(source: "manual" | "series" | "issueKey", candidates: readonly Target[]): TaskMatch {
  if (candidates.length === 1) return { kind: "matched", source, target: candidates[0] };
  if (candidates.length > 1) return { kind: "ambiguous", candidates: [...candidates].sort(compareTargets) };
  return { kind: "unassigned" };
}

function bound(resolve: ResolveTarget, day: string, binding: Binding) {
  return resolve({ day, taskId: binding.taskId }).filter(target => target.projectId === binding.projectId &&
    (binding.contractId === null || target.contractId === binding.contractId));
}

/**
 * Proposes a task for a meeting: its own manual binding, then the series
 * binding, then issue keys in the title that Ledger can bill on that day.
 * A manual binding is final even when it no longer resolves.
 */
export function matchTask({ title, day, resolve, meeting, series }: {
  title: string; day: string; resolve: ResolveTarget; meeting?: Binding; series?: Binding;
}): TaskMatch {
  if (meeting) return settle("manual", bound(resolve, day, meeting));
  if (series) return settle("series", bound(resolve, day, series));
  return settle("issueKey", issueKeys(title).flatMap(taskId => resolve({ day, taskId })));
}
