// Review 3 of the second queue, finding 2a (art. 99.Tres LIVA, BOE-A-1992-28740: the right «solo podrá ejercitarse en la
// declaración-liquidación relativa al período … en que su titular haya soportado las cuotas deducibles o en las de los
// sucesivos, siempre que no hubiera transcurrido el plazo de cuatro años»): an invoice of a filed 303 deducted less than
// it can may take the rest in a later quarter; over all quarters its deductions never exceed what it can deduct, and the
// filed quarters' figures do not move. Own seeded generator, 3 000 sets: moves, regime, share, IVA, dates, filings before
// and after the edits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { claimedInvoices, vatQuarter, type ExpenseMove, type VatExpense } from "../../src/core/spain-tax/quarter.ts";

let state = 11;
const rnd = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T>(list: readonly T[]) => list[int(list.length)];
const day = () => `${pick(["2026", "2026", "2027"])}-${String(1 + int(12)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`;
const regimes = [["es_vat", "ES", null], ["eu_reverse", "IE", "IE9999999X"], ["foreign_reverse", "US", null], ["no_invoice", "ES", null]] as const;
const quarters = [[2026, 1], [2026, 2], [2026, 3], [2026, 4], [2027, 1], [2027, 2], [2027, 3], [2027, 4]] as const;
const projects = ["_general", "proj-b"];

test("свойство: вычет по счёту по всем кварталам ≤ его вычитаемого IVA; поданные цифры не меняются (3 000 наборов)", () => {
  const bad: string[] = [];
  let remainders = 0;
  for (let set = 1; set <= 3000; set++) {
    state = set * 104729 + 3;
    let clock = 0;
    const at = () => new Date(Date.UTC(2026, 0, 1) + (clock += 60_000)).toISOString();
    let expenses: VatExpense[] = Array.from({ length: 1 + int(4) }, (_, i) => {
      const vatMinor = String((1 + int(50)) * 100);
      return { projectId: pick(projects), expenseId: `e${i}`, supplier: `Synth ${i} SL`, basis: "Factura", date: day(), currency: "EUR",
        minor: String(Number(vatMinor) * 6), category: "other", debit: null,
        vat: { baseMinor: String(Number(vatMinor) * 5), rate: "21", vatMinor, ...rnd() < 0.5 ? { businessPercent: pick([0, 50]) } : {} } };
    });
    // The most an invoice can deduct at any time: its largest IVA, or under a reverse charge 21 % of its amount.
    const most = new Map(expenses.map(row => [row.expenseId, (BigInt(row.minor) * 21n + 50n) / 100n]));
    const raise = (row: VatExpense) => { if (BigInt(row.vat!.vatMinor) > most.get(row.expenseId)!) most.set(row.expenseId, BigInt(row.vat!.vatMinor)); };
    expenses.forEach(raise);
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
        if (kind === 3) { const next = { ...row, vat: { ...row.vat!, vatMinor: String((1 + int(50)) * 100) } }; raise(next); return next; }
        if (kind === 4) { regimeOf.set(row.expenseId, pick(regimes)); return row; }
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
    const deducted = new Map<string, bigint>();
    for (const [year, quarter] of quarters) {
      const fixed = frozen.get(`${year}-${quarter}`);
      const view = fixed ?? live(year, quarter);
      for (const row of view.rows) {
        if (!row.expense) continue;
        deducted.set(row.expense.expenseId, (deducted.get(row.expense.expenseId) ?? 0n) + BigInt(row.deductibleMinor));
        if (!fixed && row.note?.includes("Остаток вычета")) remainders++;
      }
      // A filed quarter counted now never claims more for an invoice than its filing did.
      if (fixed) for (const row of live(year, quarter).rows) {
        const was = fixed.rows.find(item => item.expense?.expenseId === row.expense?.expenseId);
        if (row.expense && was && BigInt(row.deductibleMinor) > BigInt(was.deductibleMinor)) bad.push(`set ${set} ${row.expense.expenseId} grew in filed ${year}Q${quarter}`);
      }
    }
    for (const [id, total] of deducted) if (total > most.get(id)!) bad.push(`set ${set} ${id}: ${total} > ${most.get(id)}`);
  }
  assert.deepEqual(bad.slice(0, 5), []);
  assert.ok(remainders > 50, `остатков вычета: ${remainders}`);
});
