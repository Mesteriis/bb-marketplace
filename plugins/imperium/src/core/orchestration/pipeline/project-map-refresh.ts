import type { MapRefreshPlan } from "../../domain/project-map-refresh.ts";
import { setRunStage } from "./store.ts";
import { readReportValue } from "../../domain/introduction-map.ts";
import type { IntroductionRecordInput, Inventory } from "../../domain/introduction.ts";
import type { RunStamp } from "../../ports/pipeline-runs.ts";
import { readIntroductionReports } from "../../storage/introduction-reports.ts";
import { advanceProjectMap, ProjectMapReportError, readProjectMap, saveProjectMap, type SavedProjectMap } from "../../storage/project-map.ts";
import { beginMapRefresh, ownsMapRefresh, readRefreshWork, saveRefreshWork, settleMapRefresh, type RefreshJob, type RefreshWork } from "../../storage/project-map-refresh.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { startIntroduction } from "./introduction.ts";

export function startMapRefresh(
  tx: Tx, input: { readonly job: RefreshJob; readonly inventory: Inventory; readonly bindingId: string; readonly sourceKey: string; readonly work: RefreshWork; readonly by: RunStamp },
  prepareContract: (id: string) => void,
): string {
  const { job, inventory, bindingId, sourceKey, work, by } = input;
  return startIntroduction(tx, { projectId: job.projectId, options: { map: true, review: false, refresh: true, inventory, commit: inventory.commit, bindingId, sourceKey },
    now: by.now, by: by.actor }, runId => {
    beginMapRefresh(tx, job, runId, by);
    saveRefreshWork(tx, runId, work, by);
    setRunStage(tx, runId, "ex-read", by);
    prepareContract(runId);
  });
}

export function advanceMapWithoutReports(tx: Tx, projectId: string, commit: string, current: SavedProjectMap, plan: MapRefreshPlan): void {
  const keys = new Set(plan.parts.map(part => part.key));
  const parts = current.map.parts.filter(part => keys.has(part.key))
    .map(part => ({ ...part, dependsOn: part.dependsOn.filter(key => keys.has(key)) }));
  advanceProjectMap(tx, projectId, commit, { ...current.map, parts, unread: plan.unread }, plan.incomplete);
}

export function recordMapRefresh(tx: Tx, { projectId, runId, options, now, by, planRound }: IntroductionRecordInput): void {
  if (!ownsMapRefresh(tx, projectId, runId)) return;
  const current = readProjectMap(tx, projectId);
  const work = readRefreshWork(tx, runId);
  const stamp = { now, actor: by };
  if (work === undefined || current?.commit !== work.base || current.createdAt !== work.createdAt
    || current.bindingId === null || current.bindingId !== options.bindingId
    || current.sourceKey === null || current.sourceKey !== options.sourceKey) {
    settleMapRefresh(tx, projectId, runId, false, stamp);
    return;
  }
  const old = new Map(current.map.parts.map(part => [part.key, part]));
  const reports = new Map(readIntroductionReports(tx, runId, "ex-read", planRound).map(row => [row.partKey, row.report]));
  const keys = new Set(work.parts.map(part => part.key));
  const unread = new Map(work.unread.map(one => [one.path, one.reason]));
  const picked = new Set(work.selected);
  const parts = work.parts.map(part => {
    if (!picked.has(part.key)) {
      const previous = old.get(part.key);
      if (previous === undefined) throw new ProjectMapReportError(`read.${part.key}`);
      return { ...previous, dependsOn: previous.dependsOn.filter(key => keys.has(key)) };
    }
    const report = readReportValue(reports.get(part.key), part, work.parts);
    if (!report.ok) throw new ProjectMapReportError(`read.${part.key}.${report.field}`);
    const { unread: missing, ...detail } = report.value;
    for (const path of part.paths) unread.delete(path);
    for (const item of missing ?? []) unread.set(item.path, item.reason);
    return { ...detail, ...part, paths: [...part.paths] };
  });
  saveProjectMap(tx, { projectId, runId, commit: options.commit, now,
    bindingId: current.bindingId, sourceKey: current.sourceKey,
    incomplete: work.incomplete, map: { ...current.map, parts, unread: [...unread].map(([path, reason]) => ({ path, reason })) },
  });
  settleMapRefresh(tx, projectId, runId, false, stamp);
}
