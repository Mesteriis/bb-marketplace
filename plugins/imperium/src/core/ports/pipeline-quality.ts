import type { QualityStep } from "../domain/pipeline-checks.ts";
import type { QualityReport } from "../domain/quality-report.ts";
import type { QualityMeasure } from "./quality-measure.ts";

export interface QualityCore {
  call(op: "quality_decide" | "quality_measure_file" | "quality_i18n" | "quality_imports_file" | "quality_performance", payload: unknown): unknown;
}

export type QualityDecision = {
  readonly outcome: "pass" | "fail" | "unmeasured";
  readonly retry?: boolean;
  readonly report: QualityReport;
  readonly blocked: readonly string[];
};

export type DecideQuality = (step: QualityStep, measured: QualityMeasure, priorReturns: readonly (readonly string[])[]) => QualityDecision;
