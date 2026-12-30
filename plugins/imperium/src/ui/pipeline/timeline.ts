import type { Card } from "./port.ts";

type Interval = {
  start: number | null;
  end: number | null;
  waitEnd: number | null;
  level: number;
  next: string[];
  previous: string[];
};
export function timeline(
  cards: Pick<Card, "cardId" | "startedAt" | "endedAt" | "createdAt" | "after" | "blocks" | "state">[],
  now: number,
  finished = false,
) {
  const rows = new Map<string, Interval>();
  for (const c of cards)
    rows.set(c.cardId, {
      start: c.startedAt ?? c.endedAt ?? null,
      end: c.endedAt ?? (c.startedAt == null ? null : now),
      waitEnd: null,
      level: 0,
      next: [],
      previous: [],
    });
  function connect(from: string, to: string) {
    const source = rows.get(from),
      target = rows.get(to);
    if (!source || !target || source.next.includes(to)) return;
    source.next.push(to);
    target.previous.push(from);
  }
  for (const c of cards) {
    c.after.forEach((id) => connect(id, c.cardId));
    c.blocks.forEach((id) => connect(c.cardId, id));
  }
  // Плановые моменты неизвестны. В правой области единица — один уровень зависимостей.
  const remaining = new Map<string, number>(),
    queue: string[] = [];
  for (const c of cards) {
    const row = rows.get(c.cardId)!;
    if (!finished && c.state === "new" && row.start == null) row.level = 1;
    let latest = c.createdAt;
    for (const id of row.previous) latest = Math.max(latest, rows.get(id)!.end ?? now);
    latest = Math.min(latest, row.start ?? now);
    if (latest > c.createdAt) row.waitEnd = latest;
    remaining.set(c.cardId, row.previous.length);
    if (!row.previous.length) queue.push(c.cardId);
  }
  for (const id of queue) {
    const row = rows.get(id)!;
    for (const child of row.next) {
      const next = rows.get(child)!;
      if (next.level > 0) next.level = Math.max(next.level, row.level + 1);
      remaining.set(child, remaining.get(child)! - 1);
      if (!remaining.get(child)) queue.push(child);
    }
  }
  return rows;
}
