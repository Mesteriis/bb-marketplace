import { skippedStages } from "../../domain/introduction.ts";
import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
// К6 (T1575), стык 12: пары «роль, модель» версии, на которой идёт заявка, — исполнители и проверяющие всех стадий.
import type { SqlReader } from "../../storage/sql-port.ts";
import { readRun, readVersion } from "./store.ts";
import type { PipelineVersion, StageRole } from "./types.ts";

function pairsOf(version: PipelineVersion | undefined): StageRole[] {
  return (version?.stages ?? []).flatMap((stage) => (stage.kind === "owner" ? []
    : [...stage.roles, ...stage.verify.flatMap((step) => (step.kind === "agent" ? [step] : []))].map(({ role, model }) => ({ role, model }))));
}

export function readRunPairs(reader: SqlReader, campaignId: string): StageRole[] {
  const run = readRun(reader, campaignId);
  const version = run === undefined || run.version === null ? undefined : readVersion(reader, run.pipeline_id, run.version);
  const options = readIntroductionOptions(reader, campaignId);
  if (version === undefined || options === undefined) return pairsOf(version);
  const skipped = skippedStages(version, options);
  return pairsOf({ ...version, stages: version.stages.filter(stage => !skipped.has(stage.key)) });
}

/** Нужна ли пара какой-либо незаконченной заявке. Для каждой заявки читается закреплённая версия. */
export function openRunUsingPair(reader: SqlReader, pair: StageRole): string | undefined {
  const runs = reader.all<{ title: string; pipeline_id: string; version: number }>(
    `SELECT c.title, r.pipeline_id, r.version FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
     WHERE r.state NOT IN ('done', 'stopped') AND r.version IS NOT NULL ORDER BY r.created_at, r.campaign_id`,
  );
  const matches = ({ role, model }: StageRole) => role === pair.role
    && model.provider_id === pair.model.provider_id && model.model_id === pair.model.model_id;
  return runs.find((run) => pairsOf(readVersion(reader, run.pipeline_id, run.version)).some(matches))?.title;
}
