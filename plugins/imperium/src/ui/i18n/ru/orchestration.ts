import type { OrchestrationKey } from "../../../core/i18n/keys/orchestration.ts";

export const ORCHESTRATION_RU: Record<OrchestrationKey, string> = {
  "orchestration.stop.confirmed": "Остановка подтверждена",
  "orchestration.stop.stopping": "Остановка выполняется",
  "orchestration.stop.unconfirmed": "Остановка не подтверждена",
  "orchestration.revocation_unconfirmed": "Отзыв на узле не подтверждён",
  "orchestration.thread_gone.archived": "Тред исполнителя в архиве",
  "orchestration.thread_gone.deleted": "Тред исполнителя удалён",
  "orchestration.thread_gone.not_found": "Тред исполнителя не найден",
  "orchestration.thread_gone.stopped_outside": "Тред исполнителя остановлен вне Империума",
  "orchestration.reconcile_stuck": "Сверка не может прочитать хост по запуску",
};
