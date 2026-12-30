// К-Q2: факты неизменяемого git-снимка, без применения пределов.
import type { AdapterResult, CallOptions } from "./errors.ts";
import type { PerformanceItem, PerformancePlan, PerformanceSummary } from "../domain/quality-performance.ts";
import type { LayerFinding } from "../domain/quality-layers.ts";
import type { TranslationFinding } from "../domain/quality-i18n.ts";
import type { QualityCodeLanguage } from "../domain/pipeline-checks.ts";
export type { CodeLanguage } from "../domain/pipeline-checks.ts";

export interface QualityMeasureRequest {
  readonly hostId: string;
  readonly repository: string;
  readonly branch: string;
  readonly defaultBranch: string;
  readonly head: string;
  readonly copy: string | null;
  readonly performanceScope?: "card" | "final";
  /** Дата проверки исключений, yyyy-mm-dd. */
  readonly today: string;
}

export type QualityPolicy = {
  readonly mode?: "observe" | "no-regression" | "strict";
  readonly maxComplexity?: number;
  readonly required?: boolean;
};

export interface QualityChangedPath {
  readonly path: string;
  readonly previous: string | null;
  readonly status: "A" | "D" | "M" | "R" | "T";
}

export interface QualitySymbol {
  readonly name: string;
  readonly line: number;
  readonly endLine: number;
  readonly complexity: number;
}

export interface QualityFileSide {
  readonly lines: number;
  readonly symbols: readonly QualitySymbol[] | null;
  readonly gofmt?: boolean;
}

export interface QualityMeasuredFile {
  readonly path: string;
  readonly language: QualityCodeLanguage;
  readonly isNew: boolean;
  readonly isTest: boolean;
  readonly base: QualityFileSide | null;
  readonly head: QualityFileSide;
}

export type QualityMetric = "complexity" | "function_lines" | "file_lines" | "gofmt" | "govet" | "i18n" | "layers";
export type QualityMeasureReason = "unsupported_language" | "parse_error" | "too_large" | "too_many"
  | "binary" | "symlink" | "generated" | "vendored" | "excluded" | "policy_invalid"
  | "tool_missing" | "tool_version" | "timeout" | "no_copy" | "deps_missing" | "tool_error" | "catalog_missing" | "catalog_format" | "catalog_invalid" | "catalog_limit" | "policy_unknown_field"
  | "import_not_literal" | "import_unresolved" | "architecture_transitive_not_checked" | "architecture_aliases_not_checked"
  | "architecture_require_binding_not_checked" | "import_targets_limit";

export interface QualityUnmeasured {
  readonly path: string;
  readonly language: QualityCodeLanguage;
  readonly metric: QualityMetric;
  readonly reason: QualityMeasureReason;
}

export interface QualityVetFinding {
  readonly path: string;
  readonly line: number;
  readonly message: string;
}

export interface QualityMeasure {
  readonly base: string;
  readonly head: string;
  readonly policy: QualityPolicy | "invalid" | null;
  readonly changed: readonly QualityChangedPath[];
  readonly files: readonly QualityMeasuredFile[];
  readonly unmeasured: readonly QualityUnmeasured[];
  readonly govet?: readonly QualityVetFinding[];
  readonly performance?: { readonly scenarios: readonly PerformanceSummary[]; readonly findings: readonly PerformanceItem[] };
  readonly layers?: { readonly base: readonly LayerFinding[]; readonly head: readonly LayerFinding[]; readonly files: number };
  readonly translations?: { readonly base: readonly TranslationFinding[]; readonly head: readonly TranslationFinding[]; readonly files: number };
}

export interface QualityMeasureOptions extends CallOptions {
  readonly performancePlan?: (plan: PerformancePlan | null) => void;
  readonly performanceStarted?: () => void;
}

export interface QualityMeasurePort {
  measure(request: QualityMeasureRequest, options?: QualityMeasureOptions): Promise<AdapterResult<QualityMeasure>>;
}
