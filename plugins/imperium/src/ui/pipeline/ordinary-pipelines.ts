import { SCHEME_PIPELINE } from "../../core/domain/project-scheme.ts";
import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import type { PipelineRow } from "./port.ts";

/** Формы обычной заявки всегда работают с уже выбранным проектом. */
export const ordinaryPipelines = (pipes: readonly PipelineRow[]): PipelineRow[] =>
  pipes.filter(({ pipelineId }) => pipelineId !== "new-project" && pipelineId !== INTRODUCTION_PIPELINE && pipelineId !== SCHEME_PIPELINE);

export function selectedPipeline(pipes: readonly PipelineRow[], chosen?: string): string {
  if (chosen) return pipes.some(({ pipelineId }) => pipelineId === chosen) ? chosen : "";
  return pipes.find(({ pipelineId }) => pipelineId === "development")?.pipelineId ?? pipes[0]?.pipelineId ?? "";
}
