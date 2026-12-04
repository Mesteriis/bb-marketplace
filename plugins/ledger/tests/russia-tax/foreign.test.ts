import assert from "node:assert/strict";
import { test } from "node:test";
import { foreignWork, rubToEur } from "../../src/core/russia-tax/foreign.ts";

const quote = (date: string, value: string) => ({ date, value, nominal: 1, source: `https://www.cbr.ru/scripts/XML_daily.asp?date_req=${date}` });

test("рубли в евро по курсу ЦБ на дату выплаты: 300 000 ₽ по 100,0000 → 3 000,00 €; половина цента вверх", () => {
  assert.equal(rubToEur(30_000_000n, { value: "100.0000", nominal: 1 }), 300_000n);
  // 1 000,00 ₽ / 92,5 = 10,8108… → 10,81 €
  assert.equal(rubToEur(100_000n, { value: "92.5000", nominal: 1 }), 1081n);
});

test("ЭКОС по месяцам: рубли и евро раздельно, курс и источник у каждого месяца; без курса — неполно", () => {
  const view = foreignWork([
    { month: "2026-10", rubMinor: "30000000", ndflRubMinor: "4100000", rateDate: "2026-11-05" },
    { month: "2026-11", rubMinor: "30000000", ndflRubMinor: "4100000", rateDate: "2026-12-05" },
  ], new Map([["2026-11-05", quote("05.11.2026", "100.0000")], ["2026-12-05", null]]));
  assert.deepEqual(view.months.map(row => [row.month, row.rubMinor, row.eurMinor, row.ndflEurMinor, row.rate?.value ?? null]), [
    ["2026-10", "30000000", "300000", "41000", "100.0000"], ["2026-11", "30000000", null, null, null],
  ]);
  assert.deepEqual([view.rubMinor, view.ndflRubMinor, view.eurMinor, view.taxEurMinor, view.complete], ["60000000", "8200000", "300000", "41000", false]);
  assert.deepEqual(view.issues, ["Нет курса ЦБ РФ на дату выплаты: 11.2026 — сумма в евро неполная."]);
});
