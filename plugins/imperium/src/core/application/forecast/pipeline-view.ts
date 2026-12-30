// Контракт пакетного чтения для RPC и окна. Время в панели — целые числа UTC в мс.
export interface ForecastReason {
  readonly code: string;
  readonly cardId?: string;
  readonly stageKey?: string;
  readonly step?: string;
  readonly stepName?: string;
  readonly poolId?: string;
  readonly since?: number;
  readonly until?: number;
  readonly provider?: string;
}

type UnavailablePosition = {
  readonly status: "unknown" | "reestimate" | "beyond" | "cancelled" | "stopped";
};

export type ForecastPosition =
  | { readonly status: "value"; readonly remainingMs: number; readonly at: number }
  | { readonly status: "actual"; readonly at: number }
  | UnavailablePosition;

export type ConditionalPosition = { readonly status: "value"; readonly remainingMs: number } | UnavailablePosition;

export interface ForecastPathStep {
  readonly cardId: string;
  readonly stageKey: string;
  readonly step: string;
  readonly stepName?: string;
  readonly role: string;
  readonly start: number;
  readonly finish: number;
  readonly source: "lead" | "history" | "none";
  readonly sampleCount: number;
  readonly delay?: ForecastReason;
}

type TripleSeconds = readonly [number, number, number];

export interface ForecastEstimateVersion {
  readonly planTaskId: string;
  readonly planRound: number;
  readonly stageKey: string;
  readonly planKey: string;
  readonly at: number;
  readonly actorId: string;
  readonly role: string;
  readonly author: TripleSeconds | null;
  readonly verify: readonly TripleSeconds[] | null;
  readonly finish: TripleSeconds | null;
}

export interface ForecastDetail {
  readonly p50Path: readonly ForecastPathStep[];
  readonly p90Path: readonly ForecastPathStep[];
  readonly estimates: readonly ForecastEstimateVersion[];
  readonly history: readonly { readonly cardId: string; readonly sampleCount: number; readonly excluded: number; readonly unfinished: number }[];
}

export interface PipelineForecastView {
  readonly target: "result_ready" | "accepted";
  readonly p50: ForecastPosition;
  readonly p90: ForecastPosition;
  readonly source: "lead" | "history" | "mixed" | "actual" | "none";
  readonly method: "point" | "exact" | "common_pace_100" | "weighted_scenarios" | "none";
  readonly sampleCount: number;
  readonly assumptions: readonly string[];
  readonly blockers: readonly ForecastReason[];
  readonly gaps: readonly ForecastReason[];
  readonly conditional?: {
    readonly conditions: readonly ForecastReason[];
    readonly p50: ConditionalPosition;
    readonly p90: ConditionalPosition;
  };
  readonly detail?: ForecastDetail;
}

export interface ForecastRunView {
  readonly runId: string;
  readonly runRev: number;
  readonly version: number;
  readonly scopeKey: string;
  readonly asOf: number;
  readonly horizonMs: number;
  readonly readySource: "result_ready" | "done" | null;
  readonly ready: PipelineForecastView;
  readonly cards: readonly {
    readonly cardId: string;
    readonly rev: number;
    readonly round: number;
    readonly forecast: PipelineForecastView;
  }[];
}

export interface PipelineForecastsView {
  readonly now: number;
  readonly seq: number;
  readonly forecasts: readonly ForecastRunView[];
}
