import { expect, it } from "vitest";
import { ORCHESTRATION_RU } from "./orchestration.ts";

it("L0: русские подписи исходов остановки и отзыва", () => {
  expect(ORCHESTRATION_RU).toEqual({
    "orchestration.stop.confirmed": "Остановка подтверждена",
    "orchestration.stop.stopping": "Остановка выполняется",
    "orchestration.stop.unconfirmed": "Остановка не подтверждена",
    "orchestration.revocation_unconfirmed": "Отзыв на узле не подтверждён",
    "orchestration.thread_gone.archived": "Тред исполнителя в архиве",
    "orchestration.thread_gone.deleted": "Тред исполнителя удалён",
    "orchestration.thread_gone.not_found": "Тред исполнителя не найден",
    "orchestration.thread_gone.stopped_outside": "Тред исполнителя остановлен вне Империума",
    "orchestration.reconcile_stuck": "Сверка не может прочитать хост по запуску",
  });
});
