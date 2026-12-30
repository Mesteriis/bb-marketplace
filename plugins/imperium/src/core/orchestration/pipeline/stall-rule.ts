import type { RunState } from "./types.ts";

export const PIPELINE_TICK_MS = 60_000;

export interface StallFacts {
  readonly state: RunState;
  readonly working: boolean;
  readonly timedWait: boolean;
  readonly checking: boolean;
  readonly liveOutside: boolean;
  readonly hasQuestion: boolean;
  readonly queued: boolean;
  readonly mainHeld: boolean;
}

export type StallCause = "main_not_ready" | "seat_without_turn" | "no_progress";

export function eligibleForStall(facts: StallFacts): boolean {
  return facts.state === "running" && !facts.working && !facts.timedWait && !facts.checking && !facts.hasQuestion
    && !(facts.queued && facts.liveOutside);
}

export function stallReason(facts: StallFacts, elapsed: number): StallCause | null {
  if (elapsed < 300_000 || !eligibleForStall(facts)) return null;
  if (facts.mainHeld) return "main_not_ready";
  return facts.queued ? "seat_without_turn" : "no_progress";
}
