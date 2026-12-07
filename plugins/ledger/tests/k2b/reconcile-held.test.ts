// K2b, check 1, finding 2: by cash the target keeps some cost rows from the calculation on purpose (a filed 130 quarter, an
// unconfirmed IVA regime). The books' reconciliation names exactly that difference as explained; any remainder stays red.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksVerdict, reconcileIrpf } from "../../src/core/books/reconcile.ts";

const book = { incomeMinor: "640000", expensesMinor: "38910" };
const held = [{ reason: "unconfirmed" as const, deltaMinor: "4200" }];

test("K2b, проверка 1: разница расходов ровно на удержанные строки (режим IVA не подтверждён, 42,00) — объяснена, сверка не краснеет", () => {
  const differences = reconcileIrpf(book, { incomeMinor: "640000", expensesMinor: "34710" }, 2026, "модель 100", null, held);
  assert.deepEqual(differences, [{ area: "IRPF", period: "2026", document: null, title: "расходы и амортизация (модель 100)", book: "389,10 €", calc: "347,10 €",
    explained: "режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на 42,00 €" }]);
  assert.equal(booksVerdict({ guardOk: true, differences, accrualYears: [] }).ok, true);
});

test("K2b, проверка 1: поданная 130 за IV квартал 2026 (300,00) — объяснена составом подачи", () => {
  const differences = reconcileIrpf({ incomeMinor: "0", expensesMinor: "113868" }, { incomeMinor: "0", expensesMinor: "83868" }, 2026, "сбор года модели 130", null,
    [{ reason: "filed130", year: 2026, quarter: 4, deltaMinor: "30000" }]);
  assert.deepEqual(differences.map(row => [row.book, row.calc, row.explained]), [["1 138,68 €", "838,68 €",
    "поданная 130 за IV квартал 2026: расходы — состав подачи, книга больше на 300,00 €"]]);
});

test("K2b, проверка 1: разница 50,00 при удержанных 42,00 — необъяснённая, сверка красная; доход удержанием не объясняется", () => {
  const costs = reconcileIrpf(book, { incomeMinor: "640000", expensesMinor: "33910" }, 2026, "модель 100", null, held);
  // Red: the costs' difference is not exactly the held part; the explained part (42,00, from the calculation) is listed apart.
  assert.deepEqual(costs.map(row => [row.book, row.calc, row.explained]), [["389,10 €", "339,10 €", null],
    ["42,00 €", "0,00 €", "режим IVA покупки не подтверждён: расход — по подсказке расчёта (303 вычитает IVA по ней), книга больше на 42,00 €"]]);
  assert.equal(booksVerdict({ guardOk: true, differences: costs, accrualYears: [] }).ok, false);
  const income = reconcileIrpf({ incomeMinor: "644200", expensesMinor: "34710" }, { incomeMinor: "640000", expensesMinor: "34710" }, 2026, "модель 100", null, held);
  assert.deepEqual(income.map(row => [row.title, row.explained]), [["доход (модель 100)", null]]);
});

test("K2b, проверка 1: закрытый год — изменение после закрытия (−1,00) и поданная 130 (300,00) объясняют разницу вместе; остаток — красный", () => {
  const held = [{ reason: "filed130" as const, year: 2026, quarter: 4, deltaMinor: "30000" }];
  const closed = { on: "2027-02-10", live: { incomeMinor: "0", expensesMinor: "15200" } };
  const [both] = reconcileIrpf({ incomeMinor: "0", expensesMinor: "45200" }, { incomeMinor: "0", expensesMinor: "15300" }, 2026, "модель 100", closed, held);
  assert.equal(both.explained, "год закрыт 10.02.2027: модель 100 держит цифры закрытия, после закрытия изменилось на −1,00 €; "
    + "поданная 130 за IV квартал 2026: расходы — состав подачи, книга больше на 300,00 €");
  const [rest] = reconcileIrpf({ incomeMinor: "0", expensesMinor: "45300" }, { incomeMinor: "0", expensesMinor: "15300" }, 2026, "модель 100", closed, held);
  assert.equal(rest.explained, null);
});
