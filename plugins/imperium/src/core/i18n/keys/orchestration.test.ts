import { expect, it } from "vitest";
import { ORCHESTRATION_KEYS } from "./orchestration.ts";

it("P3D-05: три исхода остановки и неопределённый отзыв", () => {
  expect(ORCHESTRATION_KEYS).toEqual(["orchestration.stop.confirmed", "orchestration.stop.stopping",
    "orchestration.stop.unconfirmed", "orchestration.revocation_unconfirmed",
    "orchestration.thread_gone.archived", "orchestration.thread_gone.deleted", "orchestration.thread_gone.not_found",
    "orchestration.thread_gone.stopped_outside", "orchestration.reconcile_stuck", "orchestration.spawn_uncertain",
    "orchestration.late_thread_ownership", "orchestration.repeat_previous_thread"]);
  expect(new Set(ORCHESTRATION_KEYS).size).toBe(12);
});
