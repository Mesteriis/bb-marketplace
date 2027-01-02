// События хоста — только ускорение; источник истины — сверка (ADR-0004 §3.3 п.4).
// C-PORTS-1 1.1 (P3C-03): все имена ADR-0004 B5, отказ хоста принять имя, `observedRev` для ключа `inbox`.
import type { AdapterResult } from "./errors.ts";

export const HOST_EVENT_NAMES = [
  "thread.created",
  "thread.active",
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "interaction.pending",
  "message.queued",
  "message.dispatched",
  "message.cancelled",
  "turn.failed",
  // `experimental_*` нестабильны; `settled` есть только в SDK 0.6.255 (ADR-0004 B5, M-03).
  "experimental_thread.events",
  "experimental_thread.parentChanged",
  "experimental_thread.read",
  "experimental_thread.settled",
] as const;
export type HostEventName = (typeof HOST_EVENT_NAMES)[number];

export interface HostEvent {
  readonly name: HostEventName;
  readonly threadId: string;
  /** Мс UTC, часы адаптера на момент получения. */
  readonly at: number;
  /**
   * Что адаптер увидел у события: непустая строка, одинаковая у повторной доставки того же события. Из неё ядро строит ключ
   * `bb:<kind>:<threadId>:<observedRev>`. Правило (contracts.md C-PORTS-1 1.1, T229/T257): `thread.*` и
   * `experimental_thread.parentChanged/read` — `thread.updatedAt`; `interaction.pending` — `interaction.id`;
   * `message.*` — `<e(entry.id)>:<entry.updatedAt>`; `turn.failed` — `<e(requestId)>:<attemptNumber>` (без допустимого
   * `attemptNumber` — запасной `<e(requestId)>`; `e` экранирует `\` и `:`, T419 R-02); `experimental_thread.events` — `sequence`; `experimental_thread.settled` —
   * `<outcome>:<thread.updatedAt>`, для `cancelled` — `cancelled:<e(entry.id)>:<entry.updatedAt>`.
   */
  readonly observedRev: string;
  /** Плагин, поставивший доставленное сообщение в очередь, по данным BB. */
  readonly dispatchedByPlugin?: string;
  readonly createdByPlugin?: string;
}

export interface EventsPort {
  /**
   * Подписка. Отказ хоста принять имя — `AdapterUnsupported`, без исключения. Возвращает отписку (хост свою подписку
   * отменить не умеет: отписка снимает только обработчик). Исключения обработчика наружу не выходят.
   * События не воспроизводятся после перезагрузки плагина.
   */
  on(name: HostEventName, handler: (event: HostEvent) => void): AdapterResult<() => void>;
}
