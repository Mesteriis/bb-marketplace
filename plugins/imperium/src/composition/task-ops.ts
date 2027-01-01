// Участок операций задач в корне (P3D-01f, D764, D823): только связывание. Право вложенных проверок — тот же экземпляр, что у
// `execute`: без `authorize` обработчики не видят ни одной цели. Приёмка — `task.accept`, её источник качества — из
// `context-quality.ts` (P7-06); операции проверки регистрируются этим же участком.
// Сверка заморозки (P3D-05b, D847) — тот же объект, что у участка остановки.
import { recordOutsideFindings } from "../core/application/outside-review.ts";
import { pipelineRunsPort } from "../core/orchestration/pipeline/run-port.ts";
import { contractTransitions } from "./planning.ts";
import type { SqlReader } from "../core/storage/sql-port.ts";
import { testerSubject } from "../core/orchestration/pipeline/tester-step.ts";
import { readTesterRequirements } from "../core/orchestration/pipeline/requirements-flow.ts";
import { bindAnalysisTask } from "../core/orchestration/pipeline/change-analysis.ts";
import type { ReadTestRequirements } from "../core/ports/test-requirements.ts";
import type { OperationsContext } from "../adapters/bb/imperium-start.ts";
import { profileOfAttempt } from "../core/application/ops/author-profile.ts";
import { authorizeWithGuard, createReviewOperations, createTaskCampaignOperations, registerCatalogOperations } from "../core/application/ops/register.ts";
import { attemptProgress } from "../core/orchestration/dispatch/attempt-progress.ts";
import { contextQuality } from "./context-quality.ts";
import { closeCommandCriteria } from "../core/quality/check-store.ts";
import { graphCore } from "./graph-core.ts";
import { pinExecutor } from "./launch.ts";
import { freezeRules, stopRules } from "./stop.ts";

export const createTaskOpsSection = (testRequirements?: ReadTestRequirements<SqlReader>) => ({
  section: "task-ops",
  operations: ({ registerOperation, permissions, stops }: OperationsContext) => [createTaskCampaignOperations, createReviewOperations].forEach((create) =>
    registerCatalogOperations({ registerOperation }, create({
      authorize: authorizeWithGuard(permissions.forExecute), profileIdOf: profileOfAttempt, freeze: freezeRules, returnStop: stopRules(stops).returnStop, executorPin: pinExecutor, attempts: attemptProgress,
      graphCore: graphCore.port, commandCriteria: closeCommandCriteria, bindAnalysis: bindAnalysisTask,
      recordOutside: (ctx, taskId, findings) => recordOutsideFindings(ctx, {
        nodeId: stops.nodeId, newId: ctx.newId, runs: pipelineRunsPort, contract: contractTransitions,
      }, taskId, findings),
      ...contextQuality, testerSubject: testerSubject(testRequirements),
    }))),
});

export const taskOpsSection = createTaskOpsSection(readTesterRequirements);
