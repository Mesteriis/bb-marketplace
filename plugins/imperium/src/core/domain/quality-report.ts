import { z } from "zod";
import { layerInformational } from "./quality-layers.ts";
import { I18N_RULE_TEXT, type I18nRule } from "./quality-i18n.ts";
import { performanceFindingSchema, performanceSummarySchema } from "./quality-performance.ts";
import { CODE_LANGUAGES } from "./pipeline-checks.ts";

const metric = z.enum(["complexity", "function_lines", "file_lines", "gofmt", "govet", "policy_changed", "i18n", "layers", "performance"]);
const reason = z.enum(["unsupported_language", "tool_missing", "tool_version", "timeout", "parse_error", "no_copy", "deps_missing",
  "too_large", "too_many", "binary", "symlink", "generated", "vendored", "excluded", "policy_invalid", "policy_unavailable", "tool_error", "catalog_missing", "catalog_format", "catalog_invalid", "catalog_limit", "policy_unknown_field", "import_not_literal", "import_unresolved", "architecture_transitive_not_checked", "architecture_aliases_not_checked", "architecture_require_binding_not_checked", "import_targets_limit"]);
const number = z.int().nonnegative();
const measurement = { language: z.enum([...CODE_LANGUAGES, "other"] as const), metric, files: number };
const finding = z.object({
  id: z.string(), path: z.string(), line: number, symbol: z.string().nullable(), metric,
  layer: z.object({ target: z.string(), from: z.string(), to: z.string(), typeOnly: z.boolean() }).optional(),
  translation: z.object({ locale: z.string(), rule: z.enum(Object.keys(I18N_RULE_TEXT) as I18nRule[]) }).optional(),
  performance: performanceFindingSchema.optional(),
  value: number, limit: number, base: number.nullable(), kind: z.enum(["new", "grown", "debt", "waived", "remark"]),
});
export const qualityReportSchema = z.object({
  base: z.string().nullable(), head: z.string(), mode: z.enum(["observe", "no-regression", "strict"]), policy: z.enum(["pipeline", "repository"]),
  measured: z.array(z.object({ ...measurement, tool: z.string() })),
  unmeasured: z.array(z.object({ ...measurement, reason, location: z.string().optional() })),
  findings: z.array(finding),
  performance: z.array(performanceSummarySchema).max(3).optional(),
  findingsTotal: number.optional(),
  status: z.literal("unmeasured").optional(),
  unmeasuredFiles: number.optional(),
  unmeasuredExamples: z.array(z.string()).max(5).optional(),
  syntaxErrors: z.array(z.string()).optional(),
});
export type QualityReport = z.infer<typeof qualityReportSchema>;
export type QualityFinding = z.infer<typeof finding>;
export type ReportMetric = z.infer<typeof metric>;
export type ReportReason = z.infer<typeof reason>;

export function blocksPerformance(finding: QualityFinding): boolean {
  return finding.metric === "performance" && finding.performance?.rule === "perf_error_rate" && finding.kind === "new";
}

export function performanceAsRemark(finding: QualityFinding, observe = false): QualityFinding {
  return finding.metric === "performance" && (observe || !blocksPerformance(finding)) && (finding.kind === "new" || finding.kind === "grown")
    ? { ...finding, kind: "remark" } : finding;
}

export function blocksMeasurement(report: Pick<QualityReport, "mode">, gap: { metric: ReportMetric; reason: ReportReason }): boolean {
  if (layerInformational(gap.reason)) return false;
  if (report.mode === "observe" && (gap.metric === "i18n" || gap.metric === "layers")) return false;
  return !["generated", "vendored", "excluded"].includes(gap.reason);
}

export const hasRequiredProfileGap = (report: Pick<QualityReport, "mode" | "unmeasured">): boolean =>
  report.mode !== "observe" && report.unmeasured.some(({ metric, reason }) => metric === "i18n" || (metric === "layers" && !layerInformational(reason)));

const RETRY = new Set<ReportReason>(["parse_error", "tool_missing", "tool_error", "tool_version", "timeout",
  "too_large", "too_many", "no_copy", "deps_missing", "policy_invalid"]);

export const retryQualityReason = (reason: ReportReason): boolean => RETRY.has(reason);

const FILES = new Intl.PluralRules("ru");
const FILE_FORMS = { one: "файл", few: "файла", many: "файлов", other: "файлов", zero: "файлов", two: "файла" };

export function unmeasuredLabel(files: number | undefined): string {
  const label = "Качество не измерено";
  return files === undefined ? label : label + ": " + files + " " + FILE_FORMS[FILES.select(files)];
}
