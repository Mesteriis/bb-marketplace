import { z } from "zod";

export type PipelineEstimate = {
  readonly kind: "triangle";
  readonly triangle_ms: readonly [string, string, string];
  readonly hard: true;
};

export type PipelineForecastGate = {
  readonly code: string;
  readonly until_ms: string | null;
  readonly conditional?: true;
};

export type PipelineForecastStep = {
  readonly key: string;
  readonly role: "author" | "review" | "test" | "check" | "finish" | "summary";
  readonly needs: readonly string[];
  readonly state: "ready" | "running";
  readonly spent_ms: string | null;
  readonly estimate: PipelineEstimate | null;
  readonly gate?: PipelineForecastGate;
};

export type PipelineForecastCard = {
  readonly id: string;
  readonly campaign?: string;
  readonly stage_key: string;
  readonly plan_order: number;
  readonly created_ms: string;
  readonly after: readonly string[];
  readonly steps: readonly PipelineForecastStep[];
  readonly required: boolean;
  readonly visible: boolean;
  readonly actual_ms?: string;
  readonly cancelled?: true;
};

export type PipelineForecastPool = {
  readonly id: string;
  readonly capacity: number | null;
  readonly held_until_ms: readonly (string | null)[];
};

export type PipelineForecastInput = {
  readonly v: 1;
  readonly as_of_ms: string;
  readonly focus_campaign?: string;
  readonly campaigns?: readonly {
    readonly id: string;
    readonly started_ms: string;
    readonly last_author?: readonly [string, number];
    readonly last_review?: readonly [string, number];
  }[];
  readonly horizon_ms: string;
  readonly cards: readonly PipelineForecastCard[];
  readonly pools: readonly PipelineForecastPool[];
  readonly gate?: PipelineForecastGate;
  readonly ready_actual_ms?: string;
  readonly stopped?: true;
  readonly explain_cards?: readonly string[];
};

export type SchedulePipeline = (input: PipelineForecastInput) => unknown | Promise<unknown>;

const ms = z.string().regex(/^(0|[1-9][0-9]{0,15})$/).refine(value => Number.isSafeInteger(Number(value)));
const count = z.number().int().safe().nonnegative();
const id = z.string().min(1).max(512);

const Reason = z.strictObject({
  code: id, card_id: id.optional(), stage_key: id.optional(), step: id.optional(), pool_id: id.optional(), until_ms: ms.optional(),
});

const Link = z.strictObject({
  card_id: id, stage_key: id, step: id, role: z.enum(["author", "review", "test", "check", "finish", "summary"]),
  start_ms: ms, finish_ms: ms, source: z.enum(["lead", "history", "none"]), sample_count: count, delay: Reason.optional(),
});

const Position = z.union([
  z.strictObject({ status: z.literal("value"), remaining_ms: ms, path: z.array(Link).max(20_000).optional() }),
  z.strictObject({ status: z.literal("actual"), at_ms: ms }),
  z.strictObject({ status: z.enum(["unknown", "reestimate", "beyond", "cancelled", "stopped"]), reasons: z.array(Reason).max(20_000) }),
]);

const Forecast = z.strictObject({
  target: z.enum(["result_ready", "accepted"]), p50: Position, p90: Position,
  method: z.enum(["point", "exact", "common_pace_100", "weighted_scenarios", "none"]),
  source: z.enum(["lead", "history", "mixed", "actual", "none"]), sample_count: count,
  assumptions: z.array(id).max(30),
  conditional: z.strictObject({ conditions: z.array(Reason).max(20_000), p50: Position, p90: Position }).optional(),
});

export const PipelineForecastOutput = z.strictObject({
  v: z.literal(1), as_of_ms: ms, horizon_ms: ms, ready: Forecast,
  cards: z.array(z.strictObject({ card_id: id, forecast: Forecast })).max(2_000),
});

export type RustForecast = z.infer<typeof Forecast>;
export type RustForecastPosition = z.infer<typeof Position>;
export type RustForecastReason = z.infer<typeof Reason>;
