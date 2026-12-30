// Темп пусков: накопленные — после разморозки, снятого удержания или перезапуска — уходят не пачкой. Счёт по времени, а не
// по разборам: разбор идёт на каждое событие, и «не больше пяти за разбор» пачку бы не остановило.
import type { OutboxRow } from "../../storage/outbox.ts";

export const SPAWN_BURST = 5;
export const SPAWN_WINDOW_MS = 5_000;

export type SpawnPace = ReturnType<typeof spawnPace>;

export function spawnPace(now: () => number) {
  const sent: number[] = [];
  return {
    /** Можно ли звать BB ещё раз. */
    room(): boolean {
      while (sent.length > 0 && sent[0]! <= now() - SPAWN_WINDOW_MS) sent.shift();
      return sent.length < SPAWN_BURST;
    },
    sent: (): void => void sent.push(now()),
    /** Сколько ждать, пока освободится место. Звать после отказа `room`. */
    waitMs: (): number => Math.max(sent[0]! + SPAWN_WINDOW_MS - now(), 1),
  };
}

type Held = ((row: OutboxRow) => boolean) | undefined;

/** Темп в выдаче: какие строки пока не брать и когда разобрать остаток. Без `pace` выдача берёт всё, что есть. */
export function pacedQueue(pace: SpawnPace | undefined, defer: ((delay: number, run: () => void) => void) | undefined) {
  /** Пуск оставлен в очереди из-за темпа; отложенный разбор уже назначен. */
  let short = false;
  let deferred = false;
  return {
    /** Пока место есть, выдача берёт как обычно; кончилось — пуски остаются в очереди, прочее идёт. */
    held(from: Held): Held {
      if (pace === undefined || pace.room()) return from;
      return (row) => {
        if (from?.(row) === true) return true;
        if (row.kind !== "thread.spawn") return false;
        short = true;
        return true;
      };
    },
    sent: (): void => pace?.sent(),
    /** Остаток не ждёт чужого события: разбор назначается на момент, когда темп освободит место. */
    rest(run: () => void, batchFull: () => boolean): void {
      // Полная пачка могла закончиться на пятом пуске, не проверив следующую строку.
      const saturated = !short && pace !== undefined && !pace.room() && batchFull();
      const wanted = (short || saturated) && !deferred && defer !== undefined;
      short = false;
      if (!wanted) return;
      deferred = true;
      defer!(pace!.waitMs(), () => {
        deferred = false;
        run();
      });
    },
  };
}
