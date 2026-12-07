import assert from "node:assert/strict";
import { test } from "node:test";
import type { InvoiceView } from "../../src/core/invoices/model.ts";
import { balanceItems, checkText, invoiceState, moveLabel, movesOf, parseAmount } from "../../src/ui/settlements/model.ts";

const invoice: InvoiceView = { id: "manual:x", source: "manual", clientId: "c", contractId: "d", number: "7", year: 2026, issuedOn: "2026-12-04",
  dated: "issued", period: null, currency: "EUR", totalMinor: "785600", state: "issued", voided: null, lines: [], note: null, files: 0,
  revision: 2 };

test("состояние счёта по остатку регистра", () => {
  assert.deepEqual([invoiceState(invoice, "785600"), invoiceState(invoice, "285600"), invoiceState(invoice, "0"),
    invoiceState({ ...invoice, state: "draft" }, null), invoiceState({ ...invoice, state: "void" }, "0"), invoiceState(invoice, null)],
  ["Не оплачен", "Частично", "Оплачен", "Черновик", "Аннулирован", "Не проведён"]);
});

test("названия движений и сторно", () => {
  assert.deepEqual([moveLabel({ kind: "payment", reverses: null }), moveLabel({ kind: "payment", reverses: "x" }),
    moveLabel({ kind: "void", reverses: "x" }), moveLabel({ kind: "offset", reverses: null })],
  ["Оплата", "Сторно: оплата", "Аннулирование", "Зачёт аванса"]);
});

test("остаток по валютам: долг, аванс, пусто", () => {
  assert.deepEqual(balanceItems([{ currency: "EUR", minor: "285600", advanceMinor: "0" }, { currency: "RUB", minor: "-500000", advanceMinor: "500000" }]), [
    { id: "EUR", label: "Долг клиента · EUR", value: "2\u00a0856,00\u00a0€" },
    { id: "RUB", label: "Аванс клиента · RUB", value: "5\u00a0000,00\u00a0₽", tone: "warning" },
  ]);
  assert.deepEqual(balanceItems([]), [{ id: "none", label: "Долг клиента", value: "0", note: "Счетов и оплат нет" }]);
});

test("сверка регистра: сверен или расхождение", () => {
  assert.deepEqual(checkText({ ok: true, missing: [], extra: [], changed: [], unassigned: [], moves: 13 }),
    { ok: true, text: "Регистр сверен с документами: движений 13." });
  assert.deepEqual(checkText({ ok: false, missing: ["a"], extra: [], changed: ["b", "c"], unassigned: ["x"], moves: 14 }),
    { ok: false, text: "Расхождение регистра и документов: не проведено движений: 1, документ изменился (сумма, клиент или договор): 2. "
      + "Само не исправляется: посмотрите исправление — сторно прежних движений и движения по документам, как они есть сейчас. Счетов без договора (не проводятся): 1." });
  assert.deepEqual(checkText({ ok: false, missing: [], extra: ["a"], changed: [], negative: ["i"], unassigned: [], withoutVat: ["v"], moves: 4 }).text,
    "Расхождение регистра и документов: документ больше не даёт движений: 1, счёт оплачен сверх суммы: 1. Само не исправляется: посмотрите "
      + "исправление — сторно прежних движений и движения по документам, как они есть сейчас. Выпущены без IVA в итоге: 1.");
  // Small slices 4 and 6: the client's unallocated money — one note beside the check, by contract and currency; a foreign
  // client without the IVA question, a currency other than EUR not claimed to be in the income, devengo without the income.
  assert.deepEqual(checkText({ ok: true, missing: [], extra: [], changed: [], unassigned: ["x"], unassignedPayments: ["p"],
    clientExcess: [{ contractId: "deal", currency: "EUR", minor: "29000", domestic: true }, { contractId: "deal", currency: "USD", minor: "123456", domestic: true },
      { contractId: "us", currency: "EUR", minor: "50000", domestic: false }, { contractId: "acc", currency: "EUR", minor: "100", domestic: true, accrual: true }],
    duplicates: ["imported:a:2026:6"], moves: 9 }), { ok: true,
    text: "Регистр сверен с документами: движений 9. Счетов без договора (не проводятся): 1. Поступлений без договора (ни в одном остатке): 1. "
      + "Перенесённых счетов с номером выпущенного (учтены один раз): 1.",
    excess: "По договору deal остаются не распределёнными по счетам 290,00 EUR клиента: IVA с этой суммы не начислен, в доходе 130/100 она учтена. "
      + "Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру. "
      + "По договору deal остаются не распределёнными по счетам 1 234,56 USD клиента: IVA с этой суммы не начислен, в 130/100 она не учтена: "
      + "оплаты не в EUR в расчёт не входят. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру. "
      + "По договору us остаются не распределёнными по счетам 500,00 EUR клиента: в доходе 130/100 она учтена. Аванс это или возврат клиенту — "
      + "вопрос бухгалтеру. По договору acc остаются не распределёнными по счетам 1,00 EUR клиента: IVA с этой суммы не начислен. Аванс это "
      + "(нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру." });
});

test("конфликт номеров в тексте стража: два разных счёта с одним номером, решённый не показывается", () => {
  const conflict = { contractId: "deal", year: 2026, number: "6", ledger: { id: "l", currency: "EUR", totalMinor: "120000" },
    imported: { id: "i", currency: "EUR", totalMinor: "40000" } };
  assert.equal(checkText({ ok: false, missing: [], extra: [], changed: [], unassigned: [], conflicts: [{ ...conflict, choice: null }], moves: 14 }).text,
    "Расхождение регистра и документов: два разных счёта с номером 6 за 2026 год: выпущенный в Ledger 1\u00a0200,00\u00a0€ и перенесённый 400,00\u00a0€. "
      + "Само не исправляется: посмотрите исправление — сторно прежних движений и движения по документам, как они есть сейчас.");
  assert.equal(checkText({ ok: true, missing: [], extra: [], changed: [], unassigned: [], conflicts: [{ ...conflict, choice: "both" }], moves: 14 }).text,
    "Регистр сверен с документами: движений 14.");
});

test("сумма из поля: запятая, точка, пробелы; ноль и мусор — нет", () => {
  assert.deepEqual(["7 856,00", "7856", "7856.5", "0", "abc", "1,234"].map(parseAmount), ["785600", "785600", "785650", null, null, null]);
});

test("движения периода включительно", () => {
  const moves = ["2026-11-30", "2026-12-01", "2026-12-31", "2027-01-01"].map((date, index) =>
    ({ id: String(index), date, kind: "payment" as const, invoiceId: null, document: "p", minor: "-1", currency: "EUR", reverses: null }));
  assert.deepEqual(movesOf(moves, "2026-12-01", "2026-12-31").map(row => row.date), ["2026-12-01", "2026-12-31"]);
  assert.equal(movesOf(moves, "", "").length, 4);
});
