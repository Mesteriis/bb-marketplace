import type { SeatObservation } from "../../domain/attempt-seat.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaDelete, metaGet, metaSet } from "./meta-marks.ts";

export interface ThreadAttempt {
  readonly attempt: string;
  readonly thread: string | null;
}

import { SEAT_PREFIX } from "../../storage/pipeline-seats.ts";

export { SEAT_READ } from "../../storage/pipeline-seats.ts";

/** Ошибка годится лишь до нового наблюдения. Подтверждённое удаление переживает сбой чтения и перезапуск. */
export function noteSeatRead(tx: Tx, { attempt, thread }: ThreadAttempt, observed: SeatObservation, now: number): void {
  const key = SEAT_PREFIX + attempt;
  const prior = metaGet(tx, key);
  if (observed === "unknown" && thread !== null && prior === `gone:${thread}`) return;
  const value = thread !== null && (observed === "gone" || observed === "failed") ? `${observed}:${thread}` : undefined;
  if (value === prior) return;
  if (value === undefined) metaDelete(tx, key);
  else metaSet(tx, key, value, now, "pipeline");
}
