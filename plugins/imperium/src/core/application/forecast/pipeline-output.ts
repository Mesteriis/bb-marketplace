import { canonicalJson } from "../../storage/hash-chain.ts";
import type { RustForecast, RustForecastPosition, RustForecastReason } from "../../ports/pipeline-forecast.ts";
import type {
  ConditionalPosition, ForecastDetail, ForecastPathStep, ForecastPosition, ForecastReason, PipelineForecastView,
} from "./pipeline-view.ts";

const GAPS = new Set(["no_estimate", "reestimate", "exhausted", "scenario_duration_missing", "tail_unknown", "incomplete", "unknown_estimate", "task_graph_corrupt"]);
export type StepNames = ReadonlyMap<string, readonly string[]>;
const named = (names: StepNames | undefined, stage?: string, step?: string): string | undefined =>
  stage && step?.startsWith("verify:") ? names?.get(stage)?.[Number(step.slice(7)) - 1] : undefined;

function date(asOf: number, remainingMs: number): number {
  const at = asOf + remainingMs;
  if (!Number.isSafeInteger(at)) throw new RangeError("Время прогноза вышло за границы");
  return at;
}

function position(raw: RustForecastPosition, asOf: number): ForecastPosition {
  if (raw.status === "actual") return { status: "actual", at: Number(raw.at_ms) };
  if (raw.status !== "value") return { status: raw.status };
  const remainingMs = Number(raw.remaining_ms);
  return { status: "value", remainingMs, at: date(asOf, remainingMs) };
}

function conditionalPosition(raw: RustForecastPosition): ConditionalPosition {
  if (raw.status === "value") return { status: "value", remainingMs: Number(raw.remaining_ms) };
  return { status: raw.status === "actual" ? "unknown" : raw.status };
}

function reasonOf(raw: RustForecastReason, observed: readonly ForecastReason[], names?: StepNames): ForecastReason {
  const exact = observed.find(reason => reason.code === raw.code && reason.cardId === raw.card_id && reason.step === raw.step);
  const stepName = named(names, raw.stage_key ?? exact?.stageKey, raw.step);
  return {
    ...exact, code: raw.code,
    ...(raw.card_id === undefined ? {} : { cardId: raw.card_id }),
    ...(raw.stage_key === undefined ? {} : { stageKey: raw.stage_key }),
    ...(raw.step === undefined ? {} : { step: raw.step }),
    ...(stepName === undefined ? {} : { stepName }),
    ...(raw.pool_id === undefined ? {} : { poolId: raw.pool_id }),
    ...(raw.until_ms === undefined ? {} : { until: Number(raw.until_ms) }),
  };
}

function path(pos: RustForecastPosition, observed: readonly ForecastReason[], names?: StepNames): ForecastPathStep[] {
  if (pos.status !== "value") return [];
  return (pos.path ?? []).map(item => {
    const stepName = named(names, item.stage_key, item.step);
    return {
      cardId: item.card_id, stageKey: item.stage_key, step: item.step, role: item.role, ...(stepName ? { stepName } : {}),
      start: Number(item.start_ms), finish: Number(item.finish_ms), source: item.source, sampleCount: item.sample_count,
      ...(item.delay ? { delay: reasonOf(item.delay, observed, names) } : {}),
    };
  });
}

const why = (from: RustForecastPosition): readonly RustForecastReason[] => "reasons" in from ? from.reasons : [];

export function projectForecast(raw: RustForecast, asOf: number, observed: readonly ForecastReason[],
  detail?: Pick<ForecastDetail, "estimates" | "history">, names?: StepNames): PipelineForecastView {
  const conditional = raw.conditional;
  const reasons = [...why(raw.p50), ...why(raw.p90), ...conditional?.conditions ?? []].map(reason => reasonOf(reason, observed, names));
  const distinct = [...new Map(reasons.map(reason => [canonicalJson(reason), reason])).values()];
  return { target: raw.target, source: raw.source, method: raw.method, sampleCount: raw.sample_count, assumptions: raw.assumptions,
    blockers: distinct.filter(reason => !GAPS.has(reason.code)), gaps: distinct.filter(reason => GAPS.has(reason.code)),
    p50: position(raw.p50, asOf), p90: position(raw.p90, asOf),
    ...(conditional ? { conditional: { conditions: conditional.conditions.map(reason => reasonOf(reason, observed, names)),
      p50: conditionalPosition(conditional.p50), p90: conditionalPosition(conditional.p90) } } : {}),
    ...(detail ? { detail: { ...detail, p50Path: path(raw.p50, observed, names), p90Path: path(raw.p90, observed, names) } } : {}),
  };
}

export function withPlanContext(forecast: PipelineForecastView, missingPlan: boolean, rework: boolean): PipelineForecastView {
  const planning = missingPlan && forecast.p50.status === "unknown"
    && forecast.gaps.some(reason => reason.code === "no_estimate" || reason.code === "incomplete");
  return {
    ...forecast,
    ...(planning ? { gaps: [{ code: "no_plan" }, ...forecast.gaps.filter(reason => reason.code !== "no_estimate" && reason.code !== "incomplete")] } : {}),
    ...(rework ? { assumptions: [...forecast.assumptions, "rework_as_first_pass"] } : {}),
  };
}

export function forecastUnavailable(target: PipelineForecastView["target"], code: string): PipelineForecastView {
  return { target, p50: { status: "unknown" }, p90: { status: "unknown" }, source: "none", method: "none",
    sampleCount: 0, assumptions: [], blockers: [], gaps: [{ code }] };
}

const THREAD_ROLES = new Set(["author", "review", "test"]);

function lateStart(raw: RustForecastPosition, deadline: number, asOf: number): boolean {
  return raw.status === "value" && (raw.path ?? []).some(link =>
    THREAD_ROLES.has(link.role) && Number(link.start_ms) >= deadline && Number(link.start_ms) > asOf);
}

export function withRunDeadline(shown: PipelineForecastView, raw: RustForecast, deadline: number | null, asOf: number): PipelineForecastView {
  if (deadline === null) return shown;
  const late50 = lateStart(raw.p50, deadline, asOf);
  const late90 = lateStart(raw.p90, deadline, asOf);
  if (!late50 && !late90) return shown;
  const reason = { code: "run_deadline", until: deadline };
  const conditional = shown.conditional;
  return { ...shown, blockers: [...shown.blockers, reason],
    p50: late50 ? { status: "unknown" } : shown.p50, p90: late90 ? { status: "unknown" } : shown.p90,
    conditional: { conditions: [...conditional?.conditions ?? [], reason],
      p50: conditional?.p50 ?? conditionalPosition(raw.p50), p90: conditional?.p90 ?? conditionalPosition(raw.p90) },
  };
}
