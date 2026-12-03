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
    ["02.12.2026", "10:05", "Завершена ставка", "Реестр", "Ставка", "contracts"],
    ["02.12.2026", "10:00", "Добавлена версия договора", "Реестр", "Версия 2", "contracts"],
    ["02.12.2026", "09:15", "Выпуск счёта · № 7 · 2026-11", "Счета", "Счета", "invoices"],
    ["01.12.2026", "20:00", "Создана зашифрованная копия · snapshot-1", "Резервные копии", "Резервные копии", "backup"],
    ["01.12.2026", "08:30", "Добавлен клиент", "Реестр", "Клиент проверки", "clients"],
    ["28.11.2026", "—", "Подтверждена банковская сверка · Счёт № 7 · дата операции 2026-11-28", "Банковская сверка", "Банковская сверка", "bank"],
    ["Без даты", "—", "Налоговое напоминание отмечено · biz", "Налоги", "Налоговое планирование", "tax"],
  ]);
  assert.deepEqual(historySections(items), ["Реестр", "Счета", "Резервные копии", "Банковская сверка", "Налоги"]);
});

test("объект в ленте назван по реестру, а не внутренним ключом", () => {
  const items = historyItems({
    activity: [],
    journal: [
      entry(1, "2026-12-01T08:00:00.000Z", "project", "add", { name: "Проект Альфа", clientId: "c" }, "alpha"),
      entry(2, "2026-12-01T08:01:00.000Z", "contract", "add", { reference: "Договор проверки", clientId: "c" }, "deal"),
      entry(3, "2026-12-01T08:02:00.000Z", "rate", "add", { projectId: "alpha", contractId: "deal" }, "rate-1"),
      entry(4, "2026-12-01T08:03:00.000Z", "settlement", "setSettlement", { contractId: "deal", clientId: "c" }, "deal"),
      entry(5, "2026-12-01T08:04:00.000Z", "rate", "add", { projectId: "gone", contractId: "deal" }, "rate-2"),
      entry(6, "2026-12-01T08:05:00.000Z", "settlement", "setSettlement", { contractId: "gone", clientId: "c" }, "gone"),
    ],
    timeZone: "UTC",
  });
  assert.deepEqual(items.map(item => item.object?.label), [
    "Расчёты договора", "Ставка", "Расчёты · Договор проверки", "Ставка · Проект Альфа", "Договор проверки", "Проект Альфа",
  ]);
});

test("пока журнал прочитан не до начала, события старше его прочитанной части ждут следующей страницы", () => {
  const items = historyItems({
    activity: [
      { id: "invoice:1", title: "Выпуск счёта", detail: "", at: "2026-12-02T09:00:00.000Z" },
      { id: "bank:1", title: "Сверка", detail: "", at: "2026-11-01" },
      { id: "tax:1", title: "Напоминание", detail: "", at: null },
    ],
    journal: [entry(900, "2026-11-20T08:00:00.000Z", "client", "add", { name: "Клиент" }, "c")],
    timeZone: "UTC",
    complete: false,
  });
  assert.deepEqual(items.map(item => item.text), ["Выпуск счёта", "Добавлен клиент"]);
});

test("объект записи журнала знает клиента, договор и месяц записи, чтобы открыть их", () => {
  const items = historyItems({
    activity: [{ id: "invoice:3", title: "Выпуск счёта", detail: "№ 7", at: "2026-11-30T23:30:00.000Z" }],
    journal: [
      entry(1, "2026-10-01T08:00:00.000Z", "contract", "add", { reference: "Договор проверки", clientId: "c" }, "deal"),
      entry(2, "2026-10-02T08:00:00.000Z", "project", "add", { name: "Проект", clientId: "c" }, "p"),
      entry(3, "2026-10-03T08:00:00.000Z", "rate", "add", { projectId: "p", contractId: "deal" }, "rate-1"),
      entry(4, "2026-10-04T08:00:00.000Z", "contractVersion", "add", { version: 2, contractId: "deal" }, "v2"),
      entry(5, "2026-10-05T08:00:00.000Z", "settlement", "setSettlement", { clientId: "c", contractId: "deal" }, "deal"),
      entry(6, "2026-10-06T08:00:00.000Z", "client", "update", { name: "Клиент" }, "c"),
      entry(7, "2026-10-07T08:00:00.000Z", "business", "add", { name: "Предприниматель" }, "b"),
    ],
    timeZone: "Europe/Madrid",
  });
  assert.deepEqual(items.map(item => [item.text, item.object?.scope ?? null]), [
    ["Выпуск счёта · № 7", { month: "2026-12" }],
    ["Добавлен предприниматель", { month: "2026-10" }],
    ["Изменён клиент", { clientId: "c", month: "2026-10" }],
    ["Изменены расчёты договора", { clientId: "c", contractId: "deal", month: "2026-10" }],
    ["Добавлена версия договора", { clientId: "c", contractId: "deal", month: "2026-10" }],
    ["Добавлена ставка", { clientId: "c", contractId: "deal", month: "2026-10" }],
    ["Добавлен проект", { clientId: "c", month: "2026-10" }],
    ["Добавлен договор", { clientId: "c", contractId: "deal", month: "2026-10" }],
  ]);
});
