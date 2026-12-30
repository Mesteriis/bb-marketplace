import { z } from "zod";

export const PERFORMANCE_RULE_TEXT = {
  perf_unconfirmed: "Повтор не подтвердил нарушение",
  perf_uncertain: "Недостоверно: доверительный интервал задевает порог",
  perf_near_minimum: "Процессорное время близко к нижней границе замера",
  perf_waits: "Команда ждёт, а не считает",
  perf_cpu_unavailable: "Не удалось измерить процессорное время",
  perf_background_cpu: "Команда оставила фоновые процессы, их процессорное время не учтено",
  perf_too_short: "Слишком коротко для надёжного замера",
  perf_head_changed: "Программа сменила вершину копии",
  perf_script_changed: "Файл замера изменён, использована доверенная версия",
  perf_base_missing_script: "На базе нет скрипта",
  perf_base_exit: "База падает",
  perf_error_rate: "Превышена доля неудачных прогонов",
  perf_p95_exceeded: "Превышен предел p95",
  perf_regression: "Производительность снизилась относительно базы",
  perf_baseline_zero: "У базы p95 равен нулю",
  perf_insufficient_samples: "Недостоверно: слишком мало успешных прогонов",
  perf_noisy: "Недостоверно: слишком большой разброс",
  perf_incomparable: "Недостоверно: разные условия замера",
  perf_invalid_sample: "Недостоверно: неверные данные замера",
  perf_tree_changed: "Программа изменила входную копию",
  perf_invalid_stdout: "В stdout ожидался один объект JSON с числом value",
  perf_budget: "Истёк общий срок замера",
  perf_unavailable: "Не удалось выполнить замер",
  perf_busy: "Машина занята другим замером",
  perf_network: "Изоляция сети для этого сценария недоступна",
  perf_not_in_policy: "Команда или снимок не разрешены принятой политикой",
  perf_policy_invalid: "Неверная политика замера производительности",
  perf_policy_unknown_field: "Неизвестное поле в разделе производительности",
} as const;
export type PerformanceRule = keyof typeof PERFORMANCE_RULE_TEXT;
export const performanceRuleSchema = z.enum(Object.keys(PERFORMANCE_RULE_TEXT) as PerformanceRule[]);
const count = z.number().int().nonnegative();
export const performanceSummarySchema = z.object({
  scenario: z.string(),
  metric: z.enum(["time", "stdout"]).optional(),
  p95Us: count.optional(),
  baseP95Us: count.optional(),
  cpuMedianUs: count.optional(),
  baseCpuMedianUs: count.optional(),
  errors: count.optional(),
  total: count.optional(),
  baseErrors: count.optional(),
  baseTotal: count.optional(),
  networkIsolated: z.boolean().optional(),
  scriptSource: z.enum(["trusted", "candidate"]).optional(),
  scriptPaths: z.array(z.string().max(2000)).max(1000).optional(),
});
export const performanceFindingSchema = performanceSummarySchema.extend({ rule: performanceRuleSchema, ruleLimit: count.optional(), exitCode: z.number().int().nullable().optional(), file: z.string().optional() });
export const performancePlanSchema = z.strictObject({
  budgetMs: z.number().int().positive().max(300_000), onEachCard: z.boolean(),
});
export type PerformancePlan = z.infer<typeof performancePlanSchema>;
export type PerformanceSummary = z.infer<typeof performanceSummarySchema>;
export type PerformanceFinding = z.infer<typeof performanceFindingSchema>;
export type PerformanceItem = {
  readonly detail: PerformanceFinding;
  readonly kind: "new" | "grown" | "debt" | "remark";
  readonly value: number;
  readonly limit: number;
  readonly base: number | null;
};

export function performanceSummaryText(summary: PerformanceSummary): string {
  const unit = summary.metric === "time" ? " мс" : "";
  const cpu = summary.cpuMedianUs !== undefined || summary.baseCpuMedianUs !== undefined;
  const current = summary.p95Us === undefined ? "p95 не измерен" : `p95${cpu ? " по часам" : ""} ${summary.p95Us / 1000}${unit}`;
  const baseline = summary.baseP95Us === undefined ? "" : `, база ${summary.baseP95Us / 1000}${unit}`;
  const baseErrors = summary.baseTotal === undefined ? "" : `, на базе ${summary.baseErrors}/${summary.baseTotal}`;
  const errors = summary.total === undefined ? "" : `, ошибок ${summary.errors}/${summary.total}${baseErrors}`;
  const network = summary.networkIsolated === false ? " · изоляция сети не гарантирована" : "";
  const script = summary.scriptSource === "candidate" ? " · скрипт замера взят из карточки"
    + (summary.scriptPaths?.length ? ": " + summary.scriptPaths.join(", ") : "") : "";
  const cpuSummary = cpu ? cpuSummaryText(summary) : "";
  return `${summary.scenario} · ${current}${baseline}${cpuSummary}${errors}${network}${script}`;
}

function cpuSummaryText({ cpuMedianUs, baseCpuMedianUs }: PerformanceSummary): string {
  const measured = cpuMedianUs === undefined ? "не измерена" : `${cpuMedianUs / 1000} мс`;
  const base = baseCpuMedianUs === undefined ? "" : `, база ${baseCpuMedianUs / 1000} мс`;
  return ` · медиана CPU ${measured}${base} · учтены потомки, которых дождалась команда`;
}

export function performanceFindingText(finding: PerformanceFinding): string {
  const text = PERFORMANCE_RULE_TEXT[finding.rule];
  const rule = finding.exitCode === undefined ? text : `${text}: ${finding.exitCode === null ? "программа прервана" : `код ${finding.exitCode}`}`;
  if (finding.file !== undefined) return `${finding.scenario} — ${rule}: ${finding.file}`;
  const limit = performanceLimit(finding);
  if (limit === undefined) return `${finding.scenario} — ${rule}`;
  return `${performanceSummaryText(finding)} — ${rule} (${limit})`;
}

function performanceLimit({ rule, ruleLimit, metric }: PerformanceFinding): string | undefined {
  if (ruleLimit === undefined) return undefined;
  if (rule === "perf_error_rate") return `предел ${ruleLimit / 10000}%`;
  if (rule === "perf_regression") return `предел ${ruleLimit / 10}%`;
  if (rule === "perf_p95_exceeded") return `предел ${ruleLimit / 1000}${metric === "time" ? " мс" : ""}`;
}
