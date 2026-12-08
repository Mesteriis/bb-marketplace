// Small slice 10: what the screen «Россия и резидентство» says about the stored Bank of Russia rates. Literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cbrRatesText } from "../../src/ui/irpf/model.ts";

test("строка курсов ЦБ: сколько хранится, итог последнего запуска, ошибка своими словами", () => {
  assert.equal(cbrRatesText({ stored: 0, last: null }), "Курсы евро ЦБ РФ в Ledger: пока нет. Их запрашивает фоновый шаг при старте и раз в час.");
  assert.equal(cbrRatesText({ stored: 12, last: { startedAt: "2026-12-08T10:00:00.000Z", finishedAt: "2026-12-08T10:00:05.000Z", received: 12, left: 0, error: null } }),
    "Курсы евро ЦБ РФ в Ledger: 12 дн. Последний запуск 08.12.2026: получено 12, осталось 0.");
  assert.equal(cbrRatesText({ stored: 10, last: { startedAt: "2026-12-08T10:00:00.000Z", finishedAt: "2026-12-08T10:00:05.000Z", received: 0, left: 2,
    error: "ЦБ РФ не дал официальный курс евро на 05.03.2026." } }),
    "Курсы евро ЦБ РФ в Ledger: 10 дн. Последний запуск 08.12.2026: получено 0, осталось 2. ЦБ РФ не дал официальный курс евро на 05.03.2026.");
});

// Review 1 of small slice 10, findings 3 and 4: the run's day by Ledger's day (Madrid), not UTC; and the block's states —
// a run going on, a refused call said in words, a state that did not read.
import { cbrRatesBlock } from "../../src/ui/irpf/model.ts";

const run = { startedAt: "2026-12-08T23:30:00.000Z", finishedAt: "2026-12-08T23:30:05.000Z", received: 1, left: 0, error: null };

test("последний запуск — по дню Ledger: 08.12.2026 23:30 UTC — уже 09.12.2026 в Мадриде", () => {
  // Was: «08.12.2026».
  assert.equal(cbrRatesText({ stored: 1, last: run }), "Курсы евро ЦБ РФ в Ledger: 1 дн. Последний запуск 09.12.2026: получено 1, осталось 0.");
});

test("блок курсов: идёт, ошибка вызова, не прочитано, готово", () => {
  const ready = { status: "ready" as const, value: { stored: 1, last: run } };
  assert.deepEqual(cbrRatesBlock(ready, { busy: true, failure: null }), { line: "Курсы евро ЦБ РФ в Ledger: 1 дн. Последний запуск 09.12.2026: получено 1, осталось 0.",
    progress: "Идёт обновление курсов ЦБ: дни запрашиваются по одному; после отказа банка — с паузой.", error: null, button: "Обновление…", disabled: true });
  assert.deepEqual(cbrRatesBlock(ready, { busy: false, failure: "Сеанс владельца не найден." }), { line: "Курсы евро ЦБ РФ в Ledger: 1 дн. Последний запуск 09.12.2026: получено 1, осталось 0.",
    progress: null, error: "Курсы ЦБ не обновлены: Сеанс владельца не найден.", button: "Обновить курсы ЦБ", disabled: false });
  assert.deepEqual(cbrRatesBlock({ status: "error", message: "Сбой чтения." }, { busy: false, failure: null }), { line: null,
    progress: null, error: "Состояние курсов ЦБ не прочитано: Сбой чтения.", button: "Обновить курсы ЦБ", disabled: false });
  assert.deepEqual(cbrRatesBlock({ status: "loading" }, { busy: false, failure: null }), { line: "Загрузка курсов ЦБ…",
    progress: null, error: null, button: "Обновить курсы ЦБ", disabled: true });
});
