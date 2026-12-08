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
