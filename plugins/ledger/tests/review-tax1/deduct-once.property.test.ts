// Review 1, finding 1 as a property: whatever dates of the invoice and of its receipt the owner enters later, the IVA of
// one invoice is deducted at most once over all quarters (filed ones as fixed, open ones as counted now), and a filed
// quarter's own invoice keeps its deduction (no false «после фиксации» line). Own seeded generator, 2 000 sets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { claimedInvoices, vatQuarter, type VatExpense } from "../../src/core/spain-tax/quarter.ts";

let state = 1;
const rnd = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const int = (n: number) => Math.floor(rnd() * n);
const day = () => `2026-${String(1 + int(12)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`;

test("свойство: вычет по каждому счёту за все кварталы ≤ его IVA при любых позднейших правках дат", () => {
  for (let seed = 1; seed <= 2000; seed++) {
    state = seed;
    let expenses: VatExpense[] = Array.from({ length: 1 + int(4) }, (_, i) => {
      const date = day();
      const vatMinor = String((1 + int(50)) * 100);
      return { projectId: "_general", expenseId: `e${i}`, supplier: `Synth ${i} SL`, basis: "Factura", date, currency: "EUR", minor: "0", category: "other",
        debit: null, vat: { baseMinor: "0", rate: "21", vatMinor, ...rnd() < 0.5 ? { receivedOn: date > "2026-12-01" ? date : day() } : {} } };
    });
    const invoices = new Map<string, InvoiceDecision>(expenses.map(row => [invoiceId(row), { projectId: row.projectId, expenseId: row.expenseId,
      regime: "es_vat", supplierName: row.supplier, country: "ES", vatNumber: null, reference: "R" }]));
    const frozen = new Map<number, ReturnType<typeof vatQuarter>>();
    const live = (quarter: number) => vatQuarter({ year: 2026, quarter, sales: [], expenses, debits: [], decisions: new Map(), invoices, filed: [],
      claimed: claimedInvoices([...frozen.values()]) });
    const edit = () => {
      expenses = expenses.map(row => rnd() < 0.4 ? { ...row, ...rnd() < 0.5 ? { date: day() } : { vat: { ...row.vat!, receivedOn: day() } } } : row);
    };
    for (let quarter = 1; quarter <= 4; quarter++) {
      edit();
      if (rnd() < 0.6) frozen.set(quarter, live(quarter));
      edit();
    }
    const deducted = new Map<string, bigint>();
    for (let quarter = 1; quarter <= 4; quarter++) {
      const view = frozen.get(quarter) ?? live(quarter);
      for (const row of view.rows) if (row.expense) deducted.set(row.id, (deducted.get(row.id) ?? 0n) + BigInt(row.deductibleMinor));
      const fixed = frozen.get(quarter);
      if (fixed) {
        // The filed quarter counted now keeps every invoice it took in with the same deduction.
        const now = new Map(live(quarter).rows.map(row => [row.id, row.deductibleMinor]));
        for (const row of fixed.rows) assert.equal(now.get(row.id), row.deductibleMinor, `seed ${seed} Q${quarter} ${row.id}`);
      }
    }
    for (const row of expenses) assert.ok((deducted.get(row.expenseId) ?? 0n) <= BigInt(row.vat!.vatMinor), `seed ${seed} ${row.expenseId}`);
  }
});
