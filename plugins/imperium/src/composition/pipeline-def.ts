// К10 (T1575): участок операций конвейеров в корне — только связывание (ADR-0007 п. 9).
import type { Participant } from "../adapters/bb/imperium-start.ts";
import { createPipelineOperations } from "../core/application/ops/pipeline-def.ts";
import { registerCatalogOperations } from "../core/application/ops/register.ts";
import { archivePipeline, countOpenRuns, readPipeline, readVersion, saveVersion } from "../core/orchestration/pipeline/store.ts";
import { modelCatalog } from "./roster.ts";

export const pipelineDefSection: Participant = {
  section: "pipeline-def",
  operations: ({ registerOperation }) => registerCatalogOperations({ registerOperation }, createPipelineOperations({
    rules: { save: saveVersion, pipeline: readPipeline, version: readVersion, openRuns: countOpenRuns, archive: archivePipeline },
    catalog: modelCatalog.cell,
  })),
};
