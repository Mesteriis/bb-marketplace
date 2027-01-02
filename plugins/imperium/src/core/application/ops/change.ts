import { queueChangeReanalysis } from "../../storage/pipeline-change-analysis.ts";
import { z } from "zod";
import { CHANGE_REANALYSIS_EXHAUSTED, MAX_CHANGE_TEXT } from "../../domain/pipeline-change.ts";
import { changeRunOpen, insertPipelineChange, readPipelineChange } from "../../storage/pipeline-changes.ts";
import type { PipelineRunsPort } from "../../ports/pipeline-runs.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { touchRun } from "../../storage/pipeline-seq.ts";
import { OperationError, operationError } from "../errors.ts";
import { reject } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import { proveScope } from "./scope.ts";
import { parsePayload } from "./shared.ts";
import type { TaskOperationDeps } from "./task.ts";

export const CHANGE_CREATE_PAYLOAD = z.strictObject({
  text: z.string().max(MAX_CHANGE_TEXT).refine((value) => value.trim() !== ""),
});

export function changeCreateOperation(
  authorize: NonNullable<TaskOperationDeps["authorize"]>,
  runs: Pick<PipelineRunsPort<Tx>, "run" | "editWhileFinishing">,
): OperationDef {
  return {
    name: "change.create",
    errors: ["invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_state_conflict", "permission_denied"],
    handler(ctx) {
      if (ctx.actor.kind !== "user" || ctx.actor.via !== "ui") throw new OperationError(operationError("permission_denied"));
      const { campaign: runId } = proveScope({
        ...ctx, allowsTarget: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "change.create")?.allowed === true,
      }, { kind: "campaign" });
      const { text } = parsePayload(CHANGE_CREATE_PAYLOAD, ctx);
      if (!changeRunOpen(ctx.tx, runId)) reject("run_state_conflict");
      if (runs.run(ctx.tx, runId)?.finish_started) {
        runs.editWhileFinishing(ctx.tx, runId, { actor: ctx.actor.id, now: ctx.now });
      }
      const change = insertPipelineChange(ctx.tx, {
        runId, commandId: ctx.envelope.command_id, text, source: { kind: "panel", actorId: ctx.actor.id },
        sourceTs: ctx.now, actor: ctx.actor.id, now: ctx.now,
      });
      if (!change) throw new Error("Повтор записи изменения вне повтора команды.");
      touchRun(ctx.tx, runId);
      return {
        entityRefs: [{ type: "change_request", id: change.id, rev: change.rev }],
        payload: { run_id: runId, state: change.state, kind: change.kind },
      };
    },
  };
}

export const CHANGE_ANALYZE_PAYLOAD = z.strictObject({ id: z.string().min(1) });

export function changeAnalyzeOperation(authorize: NonNullable<TaskOperationDeps["authorize"]>, nodeId: string): OperationDef {
  return {
    name: "change.analyze", immediate: true,
    errors: ["invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_state_conflict", "permission_denied", "change_stale"],
    handler(ctx) {
      if (ctx.actor.kind !== "user" || ctx.actor.via !== "ui") throw new OperationError(operationError("permission_denied"));
      const { campaign } = proveScope({
        ...ctx, allowsTarget: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "change.create")?.allowed === true,
      }, { kind: "campaign" });
      const { id } = parsePayload(CHANGE_ANALYZE_PAYLOAD, ctx);
      if (ctx.envelope.expected_rev === undefined) return reject("invalid_payload", { field: "expected_rev" });
      const change = readPipelineChange(ctx.tx, campaign, id);
      const exhausted = change?.state === "awaiting_decision" && change.impact.failure?.code === CHANGE_REANALYSIS_EXHAUSTED;
      if (!change || (change.state !== "clarifying" && !exhausted)) return reject("change_stale");
      ctx.checkRev(change.rev);
      if (!changeRunOpen(ctx.tx, campaign)) return reject("run_state_conflict");
      const rev = queueChangeReanalysis(ctx.tx, { id, campaign_id: campaign, rev: change.rev }, change.impact,
        change.impact.reanalysis?.reason ?? "owner_requested", { now: ctx.now, actor: { ...ctx.actor }, originNodeId: nodeId,
          correlationId: ctx.envelope.correlation_id, newId: ctx.newId }, true);
      return { entityRefs: [{ type: "change_request", id, rev }], newRev: rev, payload: { state: "received" } };
    },
  };
}
