import assert from "node:assert/strict";
import { test } from "node:test";
import { historyItems, historySections } from "../../src/ui/history/model.ts";

const entry = (sequence: number, at: string, kind: string, action: string, after: object, recordId = "r"): never =>
  ({ sequence, actorId: "owner", at, kind, recordId, action, before: null, after: { kind, id: recordId, ...after } }) as never;

test("лента: события и журнал по времени, человеческим текстом, с разделом и ссылкой на объект", () => {
  const items = historyItems({
    activity: [
      { id: "invoice:3", title: "Выпуск счёта", detail: "№ 7 · 2026-11", at: "2026-12-02T09:15:00.000Z" },
      { id: "bank:5", title: "Подтверждена банковская сверка", detail: "Счёт № 7 · дата операции 2026-11-28", at: "2026-11-28" },
      { id: "tax:1", title: "Налоговое напоминание отмечено", detail: "biz", at: null },
      { id: "snapshot-1", title: "Создана зашифрованная копия", detail: "snapshot-1", at: "2026-12-01T20:00:00.000Z", source: "backup" },
    ],
    journal: [
      entry(1, "2026-12-01T08:30:00.000Z", "client", "add", { name: "Клиент проверки" }, "client"),
      entry(2, "2026-12-02T10:05:00.000Z", "rate", "closeRate", { projectId: "p" }, "rate-p"),
      entry(3, "2026-12-02T10:00:00.000Z", "contractVersion", "add", { version: 2, contractId: "deal" }, "v2"),
    ],
    timeZone: "UTC",
  });
  assert.deepEqual(items.map(item => [item.day, item.time, item.text, item.section, item.object?.label ?? null, item.object?.target ?? null]), [
    ["02.12.2026", "10:05", "Завершена ставка", "Реестр", "rate-p", "contracts"],
    ["02.12.2026", "10:00", "Добавлена версия договора", "Реестр", "Версия 2", "contracts"],
    ["02.12.2026", "09:15", "Выпуск счёта · № 7 · 2026-11", "Счета", "Счета", "invoices"],
    ["01.12.2026", "20:00", "Создана зашифрованная копия · snapshot-1", "Резервные копии", "Резервные копии", "backup"],
    ["01.12.2026", "08:30", "Добавлен клиент", "Реестр", "Клиент проверки", "clients"],
    ["28.11.2026", "—", "Подтверждена банковская сверка · Счёт № 7 · дата операции 2026-11-28", "Банковская сверка", "Банковская сверка", "bank"],
    ["Без даты", "—", "Налоговое напоминание отмечено · biz", "Налоги", "Налоговое планирование", "tax"],
  ]);
  assert.deepEqual(historySections(items), ["Реестр", "Счета", "Резервные копии", "Банковская сверка", "Налоги"]);
});
