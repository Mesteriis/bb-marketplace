import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
// К8 (T1575, долг ревью T1589): репозиторий итога заявки на машине проекта — ветка заявки и ветка по умолчанию.
import { readRun } from "../../core/orchestration/pipeline/store.ts";
import type { RepoRefusal } from "../../core/application/projects/repo-refusals.ts";
import type { BranchResult, ResultMerged, ResultOutcome } from "../../core/ports/request-branch.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { createRequestBranch } from "./request-branch.ts";

export interface ResultRepo {
  /** Вершина ветки заявки; `null` — ветки нет. */
  head(): Promise<BranchResult<string | null>>;
  reserve(signal: AbortSignal): Promise<BranchResult<{ readonly ticket: string }>>;
  merge(shown: string, ticket: string, remainingMs: number, signal: AbortSignal): Promise<BranchResult<ResultOutcome>>;
  merged(commit: string): Promise<BranchResult<ResultMerged>>;
}

/** `undefined` — машину, репозиторий или его ветку по умолчанию определить не удалось. */
export type OpenResultRepo = (context: TransportsContext, campaignId: string) => Promise<ResultRepo | RepoRefusal | undefined>;

export const openResultRepo: OpenResultRepo = async ({ bb, storage, nodeId }, campaignId) => {
  const found = storage.uow.read(reader => {
    const run = readRun(reader, campaignId);
    const project = reader.get<{ id: string }>("SELECT project_id AS id FROM campaign WHERE id=?", [campaignId])?.id;
    if (run === undefined || project == null) return undefined;
    const binding = activeRequestBinding(reader, campaignId, project, nodeId);
    return binding === undefined ? undefined : { run, project, bbProject: binding.bb_project_id };
  });
  if (found === undefined) return undefined;
  const machine = await projectMachine(bb, () => found.bbProject)(found.project);
  if (machine === undefined || "refused" in machine) return machine;
  try {
    const { defaultBranch } = await bb.sdk.projects.branches({ projectId: found.bbProject, hostId: machine.hostId, limit: 1 });
    if (!defaultBranch) return undefined;
    const target = { hostId: machine.hostId, repository: machine.repository, request: campaignId };
    const branch = createRequestBranch(bb);
    const { author } = found.run;
    return {
      head: () => branch.head(target),
      // Без ожиданий до вызова host: сверка, начатая следом, встанет в очередь репозитория после слияния.
      reserve: (signal) => branch.reserveMerge(target, signal),
      merge: (shown, ticket, remainingMs, signal) => branch.mergeResult(target, defaultBranch, author, shown, { ticket, remainingMs, signal }),
      merged: (commit) => branch.resultMerged(target, defaultBranch, commit),
    };
  } catch {
    return undefined;
  }
};
