import { skippedStages } from "../../domain/introduction.ts";
import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
// К6 (T1575), стык 12: пары «роль, модель» версии, на которой идёт заявка, — исполнители и проверяющие всех стадий.
import type { SqlReader } from "../../storage/sql-port.ts";
import { readRun, readVersion } from "./store.ts";
import type { PipelineVersion, StageRole } from "./types.ts";

function pairsOf(version: PipelineVersion | undefined, includeLive = false): StageRole[] {
  return (version?.stages ?? []).flatMap((stage) => (stage.kind === "owner" ? (includeLive && stage.live ? [stage.live] : [])
    : [...stage.roles, ...stage.verify.filter(step => step.kind === "agent")]).map(({ role, model }) => ({ role, model })));
}

export function readLiveProfilePair(reader: SqlReader, campaignId: string): StageRole | undefined {
  const run = readRun(reader, campaignId);
  if (run?.version == null) return undefined;
  const owner = readVersion(reader, run.pipeline_id, run.version)?.stages.find(stage => stage.kind === "owner");
  return owner?.kind === "owner" ? owner.live : undefined;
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
  return runs.find((run) => pairsOf(readVersion(reader, run.pipeline_id, run.version), true).some(matches))?.title;
}
