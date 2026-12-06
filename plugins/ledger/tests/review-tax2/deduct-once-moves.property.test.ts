// Review 2 of the second queue, finding 1: the pin of an invoice to the filed 303 that took it in follows the expense
// itself — moved to another project (and back), with its regime, share, IVA, dates of the invoice and of receipt changed,
// the 303 filed before and after: an invoice is deducted in one quarter at most, never above the IVA it ever had, and a
// filed quarter's figures do not move. Own seeded generator, 3 000 sets (and the probe's own without moves).
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { claimedInvoices, vatQuarter, type ExpenseMove, type VatExpense } from "../../src/core/spain-tax/quarter.ts";

let state = 7;
const rnd = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T>(list: readonly T[]) => list[int(list.length)];
const day = () => `${pick(["2026", "2026", "2027"])}-${String(1 + int(12)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`;
const regimes = [["es_vat", "ES", null], ["eu_reverse", "IE", "IE9999999X"], ["foreign_reverse", "US", null], ["no_invoice", "ES", null]] as const;
const quarters = [[2026, 1], [2026, 2], [2026, 3], [2026, 4], [2027, 1], [2027, 2], [2027, 3], [2027, 4]] as const;
const projects = ["_general", "proj-b", "proj-c"];

test("свойство: перенос расхода не снимает закрепления за поданным кварталом (3 000 наборов)", () => {
  const bad: string[] = [];
  for (let set = 1; set <= 3000; set++) {
    state = set * 7919 + 1;
    let clock = 0;
    const at = () => new Date(Date.UTC(2026, 0, 1) + (clock += 60_000)).toISOString();
    let expenses: VatExpense[] = Array.from({ length: 1 + int(4) }, (_, i) => {
      const vatMinor = String((1 + int(50)) * 100);
      return { projectId: pick(projects), expenseId: `e${i}`, supplier: `Synth ${i} SL`, basis: "Factura", date: day(), currency: "EUR",
        minor: String(Number(vatMinor) * 6), category: "other", debit: null, vat: { baseMinor: String(Number(vatMinor) * 5), rate: "21", vatMinor } };
    });
    // The most an invoice can deduct: its IVA, or under a reverse charge 21 % of its amount (half a cent up).
    const most = new Map(expenses.map(row => [row.expenseId, BigInt(row.vat!.vatMinor) > (BigInt(row.minor) * 21n + 50n) / 100n
      ? BigInt(row.vat!.vatMinor) : (BigInt(row.minor) * 21n + 50n) / 100n]));
    const regimeOf = new Map(expenses.map(row => [row.expenseId, regimes[0] as (typeof regimes)[number]]));
    const invoices = () => new Map<string, InvoiceDecision>(expenses.map(row => {
      const [regime, country, vatNumber] = regimeOf.get(row.expenseId)!;
      return [invoiceId(row), { projectId: row.projectId, expenseId: row.expenseId, regime, supplierName: row.supplier, country, vatNumber, reference: "R" }];
    }));
    const moves: ExpenseMove[] = [];
    const frozen = new Map<string, ReturnType<typeof vatQuarter> & { at: string }>();
    const live = (year: number, quarter: number) => vatQuarter({ year, quarter, sales: [], expenses, debits: [], decisions: new Map(), invoices: invoices(),
      filed: [], claimed: claimedInvoices([...frozen.values()], moves) });
    const edit = () => {
      expenses = expenses.map(row => {
        if (rnd() > 0.35) return row;
        const kind = int(7);
        if (kind === 0) return { ...row, date: day() };
        if (kind === 1) return { ...row, vat: { ...row.vat!, receivedOn: day() } };
        if (kind === 2) return { ...row, vat: { ...row.vat!, businessPercent: pick([0, 50, 100]) } };
        if (kind === 3) {
          const vatMinor = String((1 + int(50)) * 100);
          if (BigInt(vatMinor) > most.get(row.expenseId)!) most.set(row.expenseId, BigInt(vatMinor));
          return { ...row, vat: { ...row.vat!, vatMinor } };
        }
        if (kind === 4) { regimeOf.set(row.expenseId, pick(regimes)); return row; }
        // A move to another project, as moveExpense does (the decision goes with it, the move is logged).
        const to = pick(projects.filter(project => project !== row.projectId));
        moves.push({ from: invoiceId(row), to: invoiceId({ projectId: to, expenseId: row.expenseId }), at: at() });
        return { ...row, projectId: to };
      });
    };
    for (const [year, quarter] of quarters) {
      edit();
      if (rnd() < 0.6) frozen.set(`${year}-${quarter}`, { ...live(year, quarter), at: at() });
      edit();
    }
    const deducted = new Map<string, string[]>();
    for (const [year, quarter] of quarters) {
      const fixed = frozen.get(`${year}-${quarter}`);
      const view = fixed ?? live(year, quarter);
      for (const row of view.rows) {
        if (!row.expense || BigInt(row.deductibleMinor) === 0n) continue;
        deducted.set(row.expense.expenseId, [...deducted.get(row.expense.expenseId) ?? [], `${year}Q${quarter}${fixed ? "f" : ""}=${row.deductibleMinor}`]);
        if (BigInt(row.deductibleMinor) > most.get(row.expense.expenseId)!) bad.push(`set ${set} ${row.expense.expenseId} above IVA`);
      }
      // The filed quarter counted now keeps every invoice it took in: none of them is counted elsewhere.
      if (fixed) for (const row of fixed.rows) if (row.expense) {
        const now = live(year, quarter).rows.find(item => item.expense?.expenseId === row.expense!.expenseId);
        if (!now) bad.push(`set ${set} ${row.expense.expenseId} left filed ${year}Q${quarter}`);
      }
    }
    // Review 3, finding 2a (art. 99.Tres LIVA): the rest of a deduction may come in a later quarter — never above what the
    // invoice can deduct.
    for (const [id, list] of deducted) {
      const total = list.reduce((sum, item) => sum + BigInt(item.split("=")[1]), 0n);
      if (total > most.get(id)!) bad.push(`set ${set} ${id}: ${list.join(", ")}`);
    }
  }
  assert.deepEqual(bad.slice(0, 5), []);
});
