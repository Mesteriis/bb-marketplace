// T1556 (D1220): окно системы — одно на запуск: палец прикладывают к тому, что сверху. Пока владелец отвечает, тот же запрос
// ждёт того же ответа, прочим называют то, о чём уже спрашивают.
import type { OwnerPresence, PresenceAnswer } from "./owner-presence.ts";

export type WindowAnswer = PresenceAnswer | { readonly asking: string };

export interface PresenceWindow {
  readonly available: OwnerPresence["available"];
  /** `key` — запрос целиком: общий ответ получают только одинаковые; `reason` — то, что покажет система. */
  ask(key: string, reason: string, signal?: AbortSignal): Promise<WindowAnswer>;
}

interface Open {
  readonly key: string;
  readonly reason: string;
  readonly answer: Promise<PresenceAnswer>;
  /** Закрывает окно: его зовут, когда ушли все ждущие. */
  readonly drop: AbortController;
  waiting: number;
}

export function presenceWindow(presence: OwnerPresence): PresenceWindow {
  let open: Open | undefined;
  const opened = (key: string, reason: string): Open => {
    const drop = new AbortController();
    const mine: Open = {
      key, reason, drop, waiting: 0,
      answer: presence.confirm(reason, drop.signal).catch(() => "failed" as const).finally(() => {
        if (open === mine) open = undefined;
      }),
    };
    return mine;
  };
  return {
    available: (signal) => presence.available(signal),
    async ask(key, reason, signal) {
      const gone = (): boolean => signal?.aborted === true;
      if (gone()) return "failed";
      if (open !== undefined && open.key !== key) return { asking: open.reason };
      const mine = (open ??= opened(key, reason));
      mine.waiting += 1;
      const left = (): void => {
        if ((mine.waiting -= 1) === 0) mine.drop.abort();
      };
      signal?.addEventListener("abort", left, { once: true });
      try {
        const answer = await mine.answer;
        // Ушедший вызывающий «да» не получает, даже если его дождался другой.
        return gone() ? "failed" : answer;
      } finally {
        signal?.removeEventListener("abort", left);
      }
    },
  };
}
