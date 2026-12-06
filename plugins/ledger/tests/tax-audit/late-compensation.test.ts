// Tax audit № 11 (LIRPF art. 28.1): a compensation received the next year does not rewrite last year's expense — the expense
// stays in its year, the reimbursement is the next year's (a negative deduction on its day).
import assert from "node:assert/strict";
import { test } from "node:test";
import { irpfDeductions } from "../../src/core/irpf/deductions.ts";
import type { VatExpense } from "../../src/core/spain-tax/quarter.ts";

// G: the owner's own trip, 200 € in December 2026; the client's compensation outside an invoice received 01.02.2027.
const trip: VatExpense = { projectId: "p", expenseId: "trip", supplier: "Synthetic Rail", basis: "Billete", date: "2026-12-10", currency: "EUR",
  minor: "20000", category: "other", vat: null, debit: null };
const mark = (settledOn: string) => new Map([["p\u0000trip", { state: "settled", clientId: "c", settledOn, automatic: false } as never]]);
const view = (year: number, settledOn: string) => irpfDeductions({ year, expenses: [trip], debits: [], outside: [], decisions: new Map(), invoices: new Map(),
  assets: [], activityFrom: "2026-01-01", compensations: mark(settledOn) });

test("G: компенсация 01.02.2027 — расход 2026 остаётся 200 €; в 2027 возмещение −200 € на 01.02.2027", () => {
  const last = view(2026, "2027-02-01");
  assert.equal(last.expensesMinor, "20000");
  assert.match(last.rows[0].note ?? "", /Компенсировано клиентом 01\.02\.2027 — в следующем году: расход 2026 не меняется/u);
  const next = view(2027, "2027-02-01");
  assert.deepEqual(next.rows.map(row => [row.id, row.date, row.irpfMinor, row.quarter]), [["compensation:trip", "2027-02-01", "-20000", 1]]);
  assert.equal(next.expensesMinor, "-20000");
});

test("компенсация в том же году — как прежде: нетто 0 в 2026, в 2027 ничего", () => {
  assert.equal(view(2026, "2026-12-20").expensesMinor, "0");
  assert.deepEqual(view(2027, "2026-12-20").rows, []);
});
