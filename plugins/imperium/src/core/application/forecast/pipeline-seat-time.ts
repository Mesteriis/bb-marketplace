/** Лимит применим, пока у работающей карточки есть запас времени. */
export function cardTimeLimit(minutes: number | undefined, spent: number): number | undefined {
  const limit = (minutes ?? 0) * 60_000;
  return Number.isSafeInteger(limit) && limit > spent ? limit : undefined;
}

/** Остатки после исчерпания оценки, в миллисекундах. */
export function exhaustedRemaining(spent: number, remaining: number): readonly [number, number] {
  const middle = Math.min(remaining, Math.max(30_000, spent));
  return [middle, Math.min(remaining, 2 * middle)];
}

export interface SeatRelease {
  readonly at: number | null;
  readonly attemptId?: string;
  readonly byLimit?: true;
  readonly exhausted?: { readonly reserveAt: number; readonly limitAt: number; readonly workSince: number };
}
