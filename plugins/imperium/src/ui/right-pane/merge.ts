// Очередь внимания (P4-06): одна запись на `dedupeKey` — с наибольшим `rev`, при равенстве первая по порядку ответа;
// опасные раньше, затем по числу блокируемых задач, затем по `id`.
interface Queued {
  readonly id: string;
  readonly dedupeKey: string;
  readonly rev: number;
  readonly dangerous: boolean;
  readonly blockedTaskIds: readonly string[];
}

export function mergeAttention<T extends Queued>(items: readonly T[]): T[] {
  const kept = new Map<string, T>();
  for (const item of items) {
    const seen = kept.get(item.dedupeKey);
    if (seen === undefined || item.rev > seen.rev) kept.set(item.dedupeKey, item);
  }
  return [...kept.values()].sort(
    (a, b) => Number(b.dangerous) - Number(a.dangerous) || b.blockedTaskIds.length - a.blockedTaskIds.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
