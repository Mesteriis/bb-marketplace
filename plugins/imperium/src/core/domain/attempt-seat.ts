import type { ExecutionState } from "./vocab.ts";

export type SeatObservation = "busy" | "idle" | "unknown" | "gone" | "failed";

export const SEAT_ATTEMPT_STATES = [
  "queued", "dispatching", "running", "awaiting_input", "stop_requested", "unknown",
] as const satisfies readonly ExecutionState[];

const LIVE: ReadonlySet<ExecutionState | null> = new Set(SEAT_ATTEMPT_STATES);

/** Сданную работу и очередь без отправленного пуска отсекает вызывающий до проверки попытки. */
export function seatOccupied(attempt: ExecutionState | null, observed: SeatObservation): boolean {
  return LIVE.has(attempt) && observed !== "failed" && observed !== "gone";
}
