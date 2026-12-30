import type { RequestBranchPort, RequestBranchTarget } from "../../ports/request-branch.ts";
import { pendingChangeRevision, revisionFileKey } from "../../storage/applied-pipeline-change.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { metaSet } from "../dispatch/meta-marks.ts";
import { patchCard, patchRun, readCards, readRun, setRunState, touchRun, type Stamp } from "./store.ts";
import type { PipelineRun } from "./types.ts";

export function changeRevisionPath(runId: string, revNo: number): string {
  return `docs/imperium/${runId}/changes/v${revNo}.md`;
}

export async function publishChangeRevision(
  uow: UnitOfWork, branch: Pick<RequestBranchPort, "put">, target: RequestBranchTarget, run: PipelineRun, by: Stamp,
): Promise<void> {
  const change = uow.read(reader => pendingChangeRevision(reader, target.request));
  if (!change || change.file !== null) return;
  const path = changeRevisionPath(target.request, change.revNo);
  const { requirements, changes, scenarios, interfaces } = change.preview;
  const plan = change.preview.kind === "plan" ? change.preview.plan : null;
  const body = `# Редакция ${change.revNo}\n\nРешение владельца.\n\n${canonicalJson({ requirements, changes, scenarios, interfaces, plan })}\n`;
  const live = () => {
    const current = uow.read(reader => readRun(reader, target.request));
    return current?.state === "running" || (current?.state === "waiting_owner" && current.merging_head === null);
  };
  if (!live()) return;
  const result = await branch.put(target, path, body, "Редакция требований и плана", run.author);
  if (!result.ok) return;
  uow.run(tx => {
    const current = pendingChangeRevision(tx, target.request);
    if (current?.id !== change.id || current.file !== null) return;
    metaSet(tx, revisionFileKey(change.id), JSON.stringify({ path, head: result.value.head, fileHash: sha256Hex(body) }), by.now, by.actor);
    touchRun(tx, target.request);
  });
}


export function resetChangeResult(tx: Tx, runId: string, by: Stamp): void {
  if (readRun(tx, runId)?.state === "waiting_owner") setRunState(tx, runId, "running", by);
  patchRun(tx, runId, { wait_reason: null, wait_since: null, wait_params: null, result_head: null }, by);
  for (const card of readCards(tx, runId)) {
    if (card.kind === "summary") patchCard(tx, card.task_id, { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
  }
}
