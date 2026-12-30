import { describe, expect, it } from "vitest";
import { seatOccupied, type SeatObservation } from "./attempt-seat.ts";
import type { ExecutionState } from "./vocab.ts";

const OBSERVATIONS = ["busy", "idle", "unknown", "gone", "failed"] as const satisfies readonly SeatObservation[];
type Row = readonly [ExecutionState | null, readonly [boolean, boolean, boolean, boolean, boolean]];

describe("место попытки: занят, закончил ход, не прочитан, удалён, подтверждённая ошибка", () => {
  it.each<Row>([
    [null,             [false, false, false, false, false]],
    ["none",           [false, false, false, false, false]],
    ["queued",         [true,  true,  true,  false, false]],
    ["dispatching",    [true,  true,  true,  false, false]],
    ["running",        [true,  true,  true,  false, false]],
    ["awaiting_input", [true,  true,  true,  false, false]],
    ["stop_requested", [true,  true,  true,  false, false]],
    ["stopped",        [false, false, false, false, false]],
    ["finished",       [false, false, false, false, false]],
    ["failed_agent",   [false, false, false, false, false]],
    ["failed_infra",   [false, false, false, false, false]],
    ["lost",           [false, false, false, false, false]],
    ["unknown",        [true,  true,  true,  false, false]],
    ["superseded",     [false, false, false, false, false]],
  ])("попытка %s", (attempt, expected) => {
    expect(OBSERVATIONS.map((observed) => seatOccupied(attempt, observed))).toEqual(expected);
  });
});
