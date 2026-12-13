// «С прошлого визита»: when a visit begins and what moved since the one before. Pure: the clock is the snapshots' own.
import { visitCountIds, visitFigureIds, type VisitChange, type VisitSnapshot, type VisitState } from "./contract.ts";

/** Openings closer than this are one visit: the owner walked through the sections and came back. */
export const visitGapMs = 30 * 60 * 1000;

/** The state after «Обзор» was opened with `current`: a new visit is compared with what the last one saw at its end. */
export function openVisit(state: VisitState | null, current: VisitSnapshot): VisitState {
  if (!state) return { baseline: null, latest: current };
  const away = Date.parse(current.at) - Date.parse(state.latest.at) > visitGapMs;
  return { baseline: away ? state.latest : state.baseline, latest: current };
}

/** «Скрыть»: this visit is compared with nothing; the next one — with what this one saw. */
export function dismissVisit(state: VisitState): VisitState {
  return { baseline: null, latest: state.latest };
}

/**
 * What moved between two snapshots, in the screen's order: the figures, the operations, the counts. A figure or a
 * count is compared only when both snapshots read it (and a figure — in one currency): an unread source is not a change.
 */
export function visitChanges(baseline: VisitSnapshot | null, current: VisitSnapshot): VisitChange[] {
  if (!baseline) return [];
  const figures = visitFigureIds.flatMap((id): VisitChange[] => {
    const before = baseline.figures.find(row => row.id === id), after = current.figures.find(row => row.id === id);
    if (!before || !after || before.currency !== after.currency || before.month !== after.month || before.minor === after.minor) return [];
    return [{ kind: "figure", id, currency: after.currency, beforeMinor: before.minor, afterMinor: after.minor, deltaMinor: String(BigInt(after.minor) - BigInt(before.minor)) }];
  });
  const moved = (id: Extract<VisitChange, { kind: "count" }>["id"], before: number | undefined, after: number | undefined): VisitChange[] =>
    before === undefined || after === undefined || before === after ? [] : [{ kind: "count", id, before, after, delta: after - before }];
  return [
    ...figures,
    ...moved("operations", baseline.operations, current.operations),
    ...visitCountIds.flatMap(id => moved(id, baseline.counts.find(row => row.id === id)?.count, current.counts.find(row => row.id === id)?.count)),
  ];
}
