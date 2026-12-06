// Slice A guard (review 4 of the second queue), core: whatever dates of receipt the owner enters, every box of 303 in every
// quarter and the IRPF expenses come out as without them. With LEDGER_BASE=<2e388b8d plugins/ledger> the reference is the
// installed version 2e388b8d itself (it has no date of receipt); without it, this version with no dates of receipt.
// Own seeded generator, 3 000 sets; no share of business use and no devengo rate (2e388b8d has neither).
import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter, type VatDebit, type VatExpense, type VatSale } from "../../src/core/spain-tax/quarter.ts";
import { irpfDeductions } from "../../src/core/irpf/deductions.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";

const base = process.env.LEDGER_BASE;
const reference = base
  ? { vatQuarter: (await import(`${base}/src/core/spain-tax/quarter.ts`)).vatQuarter as typeof vatQuarter,
    irpfDeductions: (await import(`${base}/src/core/irpf/deductions.ts`)).irpfDeductions as typeof irpfDeductions }
  : { vatQuarter, irpfDeductions };
const sets = Number(process.env.SETS ?? 3000);
const regimes = ["es_vat", "es_vat", "es_vat", "eu_reverse", "foreign_reverse", "no_invoice", "eu_charged", null] as const;
const quarters = [2026, 2027].flatMap(year => [1, 2, 3, 4].map(quarter => ({ year, quarter })));
const day = (from: number, span: number, rnd: () => number) => new Date(Date.UTC(2026, 0, 1) + (from + Math.floor(rnd() * span)) * 86_400_000).toISOString().slice(0, 10);
const daysOf = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.UTC(2026, 0, 1)) / 86_400_000);

function generate(seed: number) {
  let state = seed * 48271 % 2147483647 || 1;
  const rnd = () => (state = state * 16807 % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(rnd() * n);
  const plain: VatExpense[] = [];
  const received: VatExpense[] = [];
  const invoices = new Map<string, InvoiceDecision>();
  for (let i = int(9); i > 0; i--) {
    const date = day(0, 730, rnd);
    const vatMinor = (1 + int(400)) * 21;
    const regime = regimes[int(regimes.length)];
    const row: VatExpense = { projectId: ["_general", "pa"][int(2)], expenseId: `e${i}`, supplier: `Synth ${i} SL`, basis: "Factura", date, currency: "EUR",
      minor: String(vatMinor * 100 / 21 + vatMinor), category: int(5) ? "other" : "equipment", debit: null,
      vat: regime === "es_vat" || int(3) === 0 ? { baseMinor: String(vatMinor * 100 / 21), rate: "21", vatMinor: String(vatMinor) } : null };
    plain.push(row);
    // The date of receipt: none, the invoice's own day, or a later day up to more than a year after (another quarter, year).
    const kind = int(4);
    const receivedOn = kind === 0 || !row.vat ? null : kind === 1 ? date : day(daysOf(date), 1 + int([20, 120, 500][int(3)]), rnd);
    received.push(receivedOn && row.vat ? { ...row, vat: { ...row.vat, receivedOn } } : row);
    if (regime) invoices.set(invoiceId(row), { projectId: row.projectId, expenseId: row.expenseId, regime, supplierName: row.supplier,
      country: regime === "foreign_reverse" ? "US" : regime === "es_vat" || regime === "no_invoice" ? "ES" : "IE", vatNumber: null, reference: `R${i}` });
  }
  const debits: VatDebit[] = Array.from({ length: int(3) }, (_, i) => ({ account: "acc", id: `d${i}`, date: day(0, 730, rnd),
    minor: `-${(1 + int(500)) * 100}`, currency: "EUR", description: ["SYNTHMIND IRELAND LTD", "SYNTHCLOUD INC", "Papelería Síntesis"][int(3)], reason: "business" as const }));
  const sales: VatSale[] = Array.from({ length: int(4) }, (_, i) => ({ id: `s${i}`, number: String(i + 1), date: day(0, 730, rnd),
    client: { id: "cl", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" as const }, currency: "EUR", minor: String((1 + int(900)) * 1000) }));
  const filed = quarters.filter(() => int(3) === 0).map(row => ({ ...row, resultMinor: String((int(5) - 2) * 1000), pendingMinor: "0" }));
  const decisions = new Map([["synthmind", { key: "synthmind", place: "eu" as const, country: "IE", vatNumber: "IE9999999X" }],
    ["synthcloud", { key: "synthcloud", place: "non_eu" as const, country: "US", vatNumber: null }]]);
  return { plain, received, invoices, debits, sales, filed, decisions };
}

const figures = (view: ReturnType<typeof vatQuarter>) => view.boxes.map(row => `${row.box}=${row.minor}`).join(" ");
const irpf = (view: ReturnType<typeof irpfDeductions>) => [view.quarters.map(row => `${row.quarter}:${row.expensesMinor}/${row.totalMinor}`).join(" "),
  ...view.rows.map(row => `${row.id} ${row.quarter} ${row.irpfMinor} ${row.vatDeductedMinor}`)].join("\n");

test(`срез А, ядро: ${sets} наборов — графы 303 всех кварталов и расходы IRPF при любых датах получения как ${base ? `в эталоне ${base.split("/").slice(-3, -2)[0]}` : "без дат получения"}`, () => {
  const bad: string[] = [];
  let moved = 0;
  for (let set = 1; set <= sets; set++) {
    const data = generate(set);
    moved += data.received.filter((row, i) => row.vat?.receivedOn && row.vat.receivedOn.slice(0, 7) !== data.plain[i].date.slice(0, 7)).length;
    const common = { sales: data.sales, debits: data.debits, decisions: data.decisions, invoices: data.invoices, filed: data.filed };
    for (const { year, quarter } of quarters) {
      const want = figures(reference.vatQuarter({ year, quarter, expenses: data.plain, ...common }));
      const got = figures(vatQuarter({ year, quarter, expenses: data.received, ...common }));
      if (got !== want) bad.push(`набор ${set} ${quarter} кв. ${year}: ${got} ≠ ${want}`);
    }
    for (const year of [2026, 2027]) {
      const input = { year, debits: data.debits, outside: [], decisions: data.decisions, invoices: data.invoices, assets: [], activityFrom: null };
      const want = irpf(reference.irpfDeductions({ ...input, expenses: data.plain }));
      const got = irpf(irpfDeductions({ ...input, expenses: data.received }));
      if (got !== want) bad.push(`набор ${set} IRPF ${year}: ${got} ≠ ${want}`);
    }
  }
  // The generator does move dates of receipt to other months (else the property would say nothing).
  assert.ok(moved > sets / 2, `дат получения в другом месяце: ${moved}`);
  assert.deepEqual(bad.slice(0, 5), []);
});
