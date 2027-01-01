import { projectSchemeCompose } from "../core/application/ops/project-scheme-compose.ts";
import { requirementChoiceAnswer } from "../core/application/ops/requirement-choice.ts";
import { staleChangeBundles } from "../core/context/bundle/store.ts";
import { reviewEvidenceForContract } from "../core/quality/check-store.ts";
import { recordDecision, reviseAcceptedContract } from "../core/planning/apply-change.ts";
import { resetChangeResult } from "../core/orchestration/pipeline/change-revision-file.ts";
import { changeDecideOperation } from "../core/application/ops/change-decision.ts";
import { changeAnalyzeOperation, changeCreateOperation } from "../core/application/ops/change.ts";
import { projectHandoff } from "../adapters/bb/project-handoff.ts";
// К8 (T1575): участок заявок конвейера в корне — только связывание (ADR-0007 п. 9). Остановка — теми же правилами, что у
// участка остановки; кампанию заявки создаёт тот же порт контракта, что и `campaign.create`.
import { ideasCreation } from "../adapters/bb/ideas-creation.ts";
import type { OperationsContext } from "../adapters/bb/imperium-start.ts";
import { createPipelineRunOperations, type PipelineRunDeps } from "../core/application/ops/pipeline-run.ts";
import { authorizeWithGuard, registerCatalogOperations } from "../core/application/ops/register.ts";
import { startRun } from "../core/orchestration/pipeline/store.ts";
import { pipelineRunsPort } from "../core/orchestration/pipeline/run-port.ts";
import { requeueWork } from "../core/orchestration/pipeline/requeue.ts";
import { publishProfileForModelRetry } from "../core/application/ops/pipeline-profiles.ts";
import { modelCatalog, rosterDeps } from "./roster.ts";
import { relaunchWork, tellWork } from "../core/orchestration/pipeline/watch.ts";
import { closeCommandCriteria } from "../core/quality/check-store.ts";
import { rewordIdea } from "../core/planning/reword.ts";
import { pinExecutor } from "./launch.ts";
import { pipelineAccept } from "./pipeline-accept.ts";
import { pipelineAuthor } from "./pipeline-author.ts";
import { publishRunProfiles } from "./pipeline-profiles.ts";
import { contractTransitions } from "./planning.ts";
import { stopRules } from "./stop.ts";

type Sources = Pick<PipelineRunDeps, "profiles" | "author" | "observed" | "ideasFacts" | "choice" | "modelRetry">;

export const composePipelineRuns = (
  { registerOperation, permissions, stops, profiles, author, observed, ideasFacts, choice, modelRetry }: Pick<OperationsContext, "registerOperation" | "permissions" | "stops"> & Sources,
) =>
  registerCatalogOperations({ registerOperation }, createPipelineRunOperations({
    nodeId: stops.nodeId, contract: contractTransitions, runs: pipelineRunsPort, rules: stopRules(stops), authorize: authorizeWithGuard(permissions.forExecute),
    profiles, author, observed, ideasFacts, choice, modelRetry,
    commandCriteria: closeCommandCriteria,
    reword: rewordIdea,
    supervision: {
      relaunch: (tx, taskId, now, replacement) => relaunchWork(tx, { pin: pinExecutor, now: () => now, newId: stops.newId }, taskId, replacement),
      tell: (tx, taskId, text, now) => tellWork(tx, { nodeId: stops.nodeId, newId: stops.newId, now: () => now }, taskId, text),
    },
  }).concat(changeAnalyzeOperation(authorizeWithGuard(permissions.forExecute), stops.nodeId), changeCreateOperation(authorizeWithGuard(permissions.forExecute), pipelineRunsPort), changeDecideOperation(authorizeWithGuard(permissions.forExecute), {
    nodeId: stops.nodeId, run: pipelineRunsPort.run, recordDecision, reviseAcceptedContract, resetResult: resetChangeResult,
    invalidate: (ctx, input) => staleChangeBundles(ctx.tx, input, { actor: { kind: ctx.actor.kind, id: ctx.actor.id }, originNodeId: stops.nodeId,
      sourceTs: ctx.now, receivedTs: ctx.now, correlationId: ctx.envelope.correlation_id, newEventId: ctx.newId })
      && reviewEvidenceForContract(ctx.tx, input.runId, input.evidenceIds, input.after, ctx.now),
  }), requirementChoiceAnswer(stops.nodeId, authorizeWithGuard(permissions.forExecute)), projectSchemeCompose({ nodeId: stops.nodeId, contract: contractTransitions, profiles, runs: pipelineRunsPort, start: startRun })));

export const pipelineRunsSection = {
  section: "pipeline-runs",
  operations: (context: OperationsContext) => composePipelineRuns({
    ...context, profiles: publishRunProfiles(context.startup.id), author: pipelineAuthor.observed,
    observed: pipelineAccept.observed, ideasFacts: ideasCreation.observed, choice: projectHandoff.observed,
    modelRetry: {
      catalog: modelCatalog.cell,
      profile: (ctx, pair, hostId) => publishProfileForModelRetry(ctx, rosterDeps(context.startup.id), pair, hostId),
      requeue: (tx, taskId, assignment, now) => requeueWork(tx, {
        pin: pinExecutor, now: () => now, newId: context.stops.newId,
      }, taskId, assignment),
    },
  }),
};
