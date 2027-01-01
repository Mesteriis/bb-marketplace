import { recordIntroductionScheme } from "../core/orchestration/pipeline/scheme-compose.ts";
import { inspectProjectScheme } from "../core/application/scheme-review.ts";
import { introductionStarter } from "../core/application/ops/pipeline-introduction.ts";
import { maskSecrets, safeReportPath } from "../core/context/sensitive/mask.ts";
import { recordReview } from "../core/application/review-ideas.ts";
import { pipelineRunsPort } from "../core/orchestration/pipeline/run-port.ts";
import { startIntroduction, type IntroductionRecord } from "../core/orchestration/pipeline/introduction.ts";
import { projectMapRecorder } from "../core/orchestration/pipeline/project-map-record.ts";
import { readIntroductionReports } from "../core/storage/introduction-reports.ts";
import type { ModelCatalog } from "../core/ports/roster.ts";
import { contractTransitions } from "./planning.ts";
import { publishRunProfiles } from "./pipeline-profiles.ts";
import { modelCatalog } from "./roster.ts";

const starter = (bootId: () => string | undefined, catalog: () => ModelCatalog | undefined) => introductionStarter({
  bootId, startRun: startIntroduction, contract: contractTransitions,
  maskWish: wish => maskSecrets(wish).text,
  profiles: (boot, ctx, runId) => publishRunProfiles(boot, catalog)(ctx, runId),
});

export const createIntroductionStart = (bootId: string, catalog: () => ModelCatalog | undefined) => starter(() => bootId, catalog);
export const introductionStart = starter(modelCatalog.bootId, modelCatalog.cell);

const redaction = { text: (text: string) => maskSecrets(text).text, path: safeReportPath };
export const schemeInspection = (nodeId: string, newId: () => string) =>
  inspectProjectScheme({ nodeId, newId, contract: contractTransitions, runs: pipelineRunsPort }, redaction);

export const introductionRecord = (nodeId: string, newId: () => string): IntroductionRecord => (tx, input) => {
  const backlog = { nodeId, newId, contract: contractTransitions, runs: pipelineRunsPort };
  const handlers: readonly IntroductionRecord[] = [
    projectMapRecorder(readIntroductionReports),
    recordIntroductionScheme(inspectProjectScheme(backlog, redaction)),
    (inside, completed) => recordReview(inside, { ...completed, backlog }),
  ];
  handlers.forEach(record => record(tx, input));
};
