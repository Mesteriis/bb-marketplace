// K2b, stage 2, «старый расчёт = новый» through the core, 1 000 random quarters: 303 counted by the frozen former code
// (tests/support/former-vat-quarter.ts, origin/main 356e4beb) and 303 reading the record books' IVA of each document — the
// books' own functions (saleAmounts, purchaseAmounts) over the same documents — give every casilla, every row and 349 to
// the cent. Sales by the client's type and by the line's regime at 21/10/4 %, EU and non-EU clients, a client without a
// type, purchases under each regime with a share of business use, foreign-currency invoices at the owner's rate, debits by
// the supplier's place, refunds. Then mutations of the books (± base, ± quota, a lost line, the wrong quarter): the new 303
// moves and the reconciliation against the former calculation is never «Сходятся». Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseAmounts, purchaseEuro, saleAmounts } from "../../src/core/books/amounts.ts";
import type { BookClient, PurchaseDocument, PurchaseRegime } from "../../src/core/books/documents.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileVat } from "../../src/core/books/reconcile.ts";
import type { BookVat } from "../../src/core/books/vat.ts";
import { invoiceId, type InvoiceDecision } from "../../src/core/spain-tax/invoices.ts";
import { vatQuarter, type VatDebit, type VatExpense, type VatSale } from "../../src/core/spain-tax/quarter.ts";
import { supplierKey, type SupplierDecision } from "../../src/core/spain-tax/suppliers.ts";
import { vatQuarter as formerVatQuarter } from "../support/former-vat-quarter.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const pad = (n: number) => String(n).padStart(2, "0");
/** Small slice 9, item 6 — the one intended change of text: a sale without its rate is named apart («Продажи в валюте…»);
 *  the former code said one «Списания не в EUR…» for sales and debits together. Merged back here, nothing else. */
const formerIssues = (issues: readonly string[]) => {
  const sales = issues.find(issue => issue.startsWith("Продажи в валюте без суммы в EUR: "));
  if (!sales) return issues;
  const count = (issue: string | undefined) => issue ? Number(/: (\d+)/u.exec(issue)![1]) : 0;
  const debits = issues.find(issue => issue.startsWith("Списания не в EUR без суммы в EUR: "));
  const merged = `Списания не в EUR без суммы в EUR: ${count(sales) + count(debits)}.`;
  return issues.flatMap(issue => issue === sales ? [merged] : issue === debits ? [] : [issue]);
};
const strip = (view: object) => {
  const { source: _source, sourceReason: _reason, calculationRows: _rows, calculationParts: _parts, ...rest } = view as Record<string, unknown>;
  return Array.isArray(rest.issues) ? { ...rest, issues: formerIssues(rest.issues as string[]) } : rest;
};
const clients = [
  { id: "es", name: "Cliente ES", country: "ES", taxId: "B00000000", taxKind: "es_business" as const },
  { id: "de", name: "Kunde DE", country: "DE", taxId: "DE999999999", taxKind: "eu_business" as const },
  { id: "fr", name: "Client FR sans NIF", country: "FR", taxKind: "eu_business" as const },
  { id: "us", name: "Client US", country: "US", taxKind: "non_eu_business" as const },
  { id: "pt", name: "Particular PT", country: "PT", taxKind: "eu_individual" as const },
  { id: "xx", name: "Sin tipo" },
];
const bookClient = (client: VatSale["client"]): BookClient | null => client
  ? { id: client.id, name: client.name, country: client.country ?? null, taxId: client.taxId ?? null, taxKind: client.taxKind ?? null } : null;
const regimeOf = (decision: SupplierDecision | undefined): PurchaseRegime | null => !decision || decision.place === "unknown" ? null
  : decision.place === "es" ? "no_invoice" : decision.place === "eu" ? "eu_reverse" : "foreign_reverse";

/** One random quarter (IV 2026): the calculation's input, and the books' IVA of each document from the same documents. */
export function quarterOf(seed: number) {
  const next = generator(seed);
  const day = () => `2026-${pad(10 + next(3))}-${pad(1 + next(28))}`;
  const sales: VatSale[] = [];
  for (let index = 0; index < next(6); index++) {
    const client = next(8) === 0 ? null : clients[next(clients.length)];
    const minor = String((next(6) === 0 ? -1 : 1) * (100 + next(900_000)));
    const usd = next(12) === 0;
    const own = next(3) === 0;
    const rate = own ? (["21", "10", "4"] as const)[next(3)] : undefined;
    const treatment = own ? (["domestic", "eu_b2b", "non_eu"] as const)[next(3)] : undefined;
    // A line's own rate comes with the quota the invoice fixes (Ledger invoices fix it at issue).
    const quotaMinor = treatment === "domestic" ? String(Math.round(Number(minor) * Number(rate) / 100)) : undefined;
    sales.push({ id: `s${index}`, number: `N-${index}`, date: day(), client, currency: usd ? "USD" : "EUR", minor,
      ...treatment ? { treatment } : {}, ...rate && treatment === "domestic" ? { rate, quotaMinor } : {} });
  }
  const decisions = new Map<string, SupplierDecision>();
  const invoices = new Map<string, InvoiceDecision>();
  const expenses: VatExpense[] = [];
  const regimes = ["es_vat", "eu_reverse", "eu_charged", "foreign_reverse", "no_invoice"] as const;
  for (let index = 0; index < next(6); index++) {
    const base = 100 + next(400_000);
    const negative = next(8) === 0;
    const fx = next(6) === 0;
    const share = next(4) === 0 ? 1 + next(99) : undefined;
    const vat = next(5) === 0 ? null : { baseMinor: String(negative ? -base : base), rate: "21", vatMinor: String(Math.round((negative ? -base : base) * 0.21)),
      ...share === undefined ? {} : { businessPercent: share } };
    const total = vat ? Number(vat.baseMinor) + Number(vat.vatMinor) : (negative ? -base : base);
    const expense: VatExpense = { projectId: "_general", expenseId: `e${index}`, supplier: `PROVEEDOR ${index} SL`, basis: "factura", vat,
      date: day(), currency: fx ? "USD" : "EUR", minor: String(total), category: "other", debit: null,
      ...fx ? { fx: { rate: (["0.9234", "1.0842", "0.0107"] as const)[next(3)], on: "2026-10-01", source: "Banco de España" } } : {} };
    expenses.push(expense);
    if (next(4) !== 0) {
      const regime = regimes[next(regimes.length)];
      const country = regime === "es_vat" || regime === "no_invoice" ? "ES" : regime === "foreign_reverse" ? "US" : "IE";
      invoices.set(invoiceId(expense), { projectId: "_general", expenseId: expense.expenseId, regime, supplierName: `Proveedor ${index} SL`, country,
        vatNumber: country === "US" ? null : `${country}1234567X`, reference: `F-${index}` });
    }
  }
  const debits: VatDebit[] = [];
  for (let index = 0; index < next(5); index++) {
    const description = `CARGO PROVEEDOR ${index}`;
    const place = (["es", "eu", "non_eu", "unknown", null] as const)[next(5)];
    if (place) decisions.set(supplierKey(description)!, { key: supplierKey(description)!, place, country: place === "eu" ? "IE" : place === "es" ? "ES" : place === "non_eu" ? "US" : null,
      vatNumber: null });
    const minor = String((next(6) === 0 ? 1 : -1) * (100 + next(300_000)));
    debits.push({ account: "a", id: `d${index}`, date: day(), minor, currency: next(10) === 0 ? "RUB" : "EUR", description, reason: "business" });
  }
  const input = { year: 2026, quarter: 4, sales, expenses, debits, decisions, invoices, filed: [] };

  // The books' IVA of each document, by the books' own functions over the documents (as readBookSources gives them).
  const books = new Map<string, BookVat>();
  const placed = { period303: { year: 2026, quarter: 4 }, date303: null };
  for (const sale of sales) {
    if (sale.currency !== "EUR") continue;
    const amounts = saleAmounts({ key: `sale:${sale.id}`, invoice: sale.id, number: sale.number, date: sale.date, issuedOn: sale.date, currency: sale.currency,
      client: bookClient(sale.client), baseMinor: sale.minor, vat: sale.treatment ?? "client", rate: sale.rate ?? null, quotaMinor: sale.quotaMinor ?? null,
      origin: null, retention: null, placed });
    books.set(`sale:${sale.id}`, { treatment: amounts.treatment, baseMinor: amounts.baseMinor, quotaMinor: amounts.quotaMinor, deductibleMinor: amounts.deductibleMinor, boxes: amounts.boxes });
  }
  const purchase = (key: string, document: Omit<PurchaseDocument, "key" | "placed" | "asset" | "compensation">) => {
    const own: PurchaseDocument = { ...document, key, placed, asset: null, compensation: null };
    const amount = purchaseEuro(own);
    if (amount === null) return;
    const amounts = purchaseAmounts(own, amount);
    books.set(key, { treatment: amounts.treatment, baseMinor: amounts.baseMinor, quotaMinor: amounts.quotaMinor, deductibleMinor: amounts.deductibleMinor, boxes: amounts.boxes });
  };
  for (const expense of expenses) {
    const decision = invoices.get(invoiceId(expense));
    const supplier = decision ? undefined : decisions.get(supplierKey(expense.supplier) ?? "");
    purchase(`purchase:${expense.expenseId}`, { kind: "expense", title: expense.supplier, number: null, date: expense.date, supplier: null,
      minor: expense.minor, currency: expense.currency, euro: expense.fx ? { fxRate: expense.fx.rate } : null,
      vat: expense.vat ? { baseMinor: expense.vat.baseMinor, vatMinor: expense.vat.vatMinor, rate: expense.vat.rate, businessPercent: expense.vat.businessPercent ?? null, receivedOn: null } : null,
      regime: decision?.regime ?? regimeOf(supplier), basis: decision ? "invoice" : supplier && supplier.place !== "unknown" ? "supplier" : "none" });
  }
  for (const debit of debits) {
    const supplier = decisions.get(supplierKey(debit.description) ?? "");
    purchase(`purchase:${debit.id}`, { kind: "debit", title: debit.description, number: null, date: debit.date, supplier: null, minor: debit.minor,
      currency: debit.currency, euro: null, vat: null, regime: regimeOf(supplier), basis: supplier && supplier.place !== "unknown" ? "supplier" : "none" });
  }
  return { input, books, next };
}

const line = (document: string, vat: BookVat, quarter = 4): BookLine => ({ book: document.startsWith("sale:") ? "issued" : "received", document, number: null, title: document,
  counterparty: null, operationOn: "2026-11-01", period: { year: 2026, quarter }, currency: "EUR", irpf: null,
  vat: { treatment: vat.treatment, baseMinor: vat.baseMinor, rate: null, quotaMinor: vat.quotaMinor, deductibleMinor: vat.deductibleMinor, boxes: [...vat.boxes] } });
const calcOf = (view: ReturnType<typeof formerVatQuarter>) => ({ period: { year: 2026, quarter: 4 }, changed: [], apart: [], amendments: [],
  rows: view.rows.filter(row => row.form !== "349" && !row.late303 && row.treatment !== "foreign_currency")
    .map(row => ({ key: `${row.kind}:${row.id}`, title: row.title, hint: row.basis === "invoice_hint", baseMinor: row.baseMinor, vatMinor: row.outputMinor, deductibleMinor: row.deductibleMinor })) });

/**
 * The one allowed difference (owner's decision, dispatch-small-7 item 3): a negative amount in another currency at the
 * owner's rate is now the nearest cent (away from zero), the former code rounded it up — at most one cent per such document,
 * in its row and in the sums of the boxes, 349 and the result it enters. Everything else to the cent.
 */
function compare(now: unknown, old: unknown, allowance: bigint, path = ""): string[] {
  if (typeof now === "string" && typeof old === "string" && /^-?\d+$/u.test(now) && /^-?\d+$/u.test(old) && /Minor$|\.minor$/u.test(path)) {
    const gap = BigInt(now) - BigInt(old);
    return (gap < 0n ? -gap : gap) <= allowance ? [] : [`${path}: ${old} → ${now}`];
  }
  if (Array.isArray(now) && Array.isArray(old)) {
    if (now.length !== old.length) return [`${path}: длина ${old.length} → ${now.length}`];
    return now.flatMap((item, at) => compare(item, old[at], allowance, `${path}[${at}]`));
  }
  if (now && old && typeof now === "object" && typeof old === "object") {
    const keys = [...new Set([...Object.keys(now), ...Object.keys(old)])];
    return keys.flatMap(key => compare((now as Record<string, unknown>)[key], (old as Record<string, unknown>)[key], allowance, `${path}.${key}`));
  }
  return JSON.stringify(now) === JSON.stringify(old) ? [] : [`${path}: ${JSON.stringify(old)} → ${JSON.stringify(now)}`];
}

test("K2b, этап 2: старый расчёт 303 = новый (из книг) через ядро — каждая графа, строка и 349 до цента, кроме ≤ 1 цента на документ с отрицательной суммой в валюте (1 000 кварталов)", () => {
  const seen = { rows: 0, kept: 0, foreign: 0, negative: 0, fxNegative: 0, moved: 0 };
  const mismatched: string[] = [];
  for (let round = 0; round < 1000; round++) {
    const { input, books } = quarterOf(71000 + round);
    const old = formerVatQuarter(input);
    const now = vatQuarter({ ...input, books });
    seen.rows += now.rows.length;
    seen.kept += now.calculationRows?.length ?? 0;
    seen.foreign += input.expenses.filter(row => row.fx).length;
    seen.negative += now.rows.filter(row => row.baseMinor.startsWith("-")).length;
    const fxNegative = new Set(input.expenses.filter(row => row.currency !== "EUR" && row.fx && row.minor.startsWith("-")).map(row => row.expenseId));
    seen.fxNegative += fxNegative.size;
    // Rows other than those documents: exactly as before; theirs and the sums — within one cent per such document.
    const exact = (view: { rows: readonly { kind: string; id: string }[] }) => view.rows.filter(row => !(row.kind === "purchase" && fxNegative.has(row.id)));
    if (JSON.stringify(exact(strip(now) as typeof old)) !== JSON.stringify(exact(old))) mismatched.push(`квартал ${round}: строки`);
    const gaps = compare(strip(now), old, BigInt(fxNegative.size));
    if (gaps.length) mismatched.push(`квартал ${round}: ${gaps.join("; ")}`);
    if (JSON.stringify(strip(now)) !== JSON.stringify(old)) seen.moved++;
    assert.equal(now.source, "books");
  }
  assert.deepEqual(mismatched, []);
  assert.ok(seen.rows > 3000 && seen.kept > 100 && seen.foreign > 200 && seen.negative > 300 && seen.fxNegative > 20 && seen.moved > 0, JSON.stringify(seen));
});

test("K2b, этап 2: мутации книги (± база, ± квота, потерянная строка, не тот квартал) — 303 из книг сдвигается, сверка с прежним расчётом никогда не «Сходятся» (1 000 кварталов)", () => {
  const kinds = { base: 0, quota: 0, lost: 0, quarter: 0 };
  for (let round = 0; round < 1000; round++) {
    const { input, books, next } = quarterOf(81000 + round);
    const old = formerVatQuarter(input);
    // The documents the new 303 reads from the books (not kept from the calculation).
    const kept = new Set((vatQuarter({ ...input, books }).calculationRows ?? []).map(row => row.key));
    const counted = new Set(old.rows.map(row => `${row.kind}:${row.id}`).filter(key => !kept.has(key)));
    const candidates = [...books.keys()].filter(key => counted.has(key));
    if (!candidates.length) continue;
    const target = candidates[next(candidates.length)];
    const own = books.get(target)!;
    const kind = (["base", "quota", "lost", "quarter"] as const)[next(4)];
    const delta = String((next(2) ? 1 : -1) * (1 + next(5_000)));
    const mutated = new Map(books);
    let quarter = 4;
    if (kind === "base") mutated.set(target, { ...own, baseMinor: (BigInt(own.baseMinor) + BigInt(delta)).toString() });
    if (kind === "quota") mutated.set(target, target.startsWith("sale:") || own.quotaMinor !== "0" ? { ...own, quotaMinor: (BigInt(own.quotaMinor) + BigInt(delta)).toString() }
      : { ...own, deductibleMinor: (BigInt(own.deductibleMinor) + BigInt(delta)).toString() });
    if (kind === "lost" || kind === "quarter") mutated.delete(target);
    if (kind === "quarter") quarter = 3;
    kinds[kind]++;
    const now = vatQuarter({ ...input, books: mutated });
    const lines = [...mutated].map(([document, vat]) => line(document, vat));
    if (kind === "quarter") lines.push(line(target, own, quarter));
    const differences = reconcileVat(lines, [calcOf(old)]).filter(row => row.explained === null);
    // «Сходятся» needs every difference explained: a defect of the books is never.
    assert.ok(differences.some(row => row.document === target), `квартал ${round}: ${kind} ${target} не назван`);
    // The new 303 reads the books: its row of the document moved.
    const before = old.rows.find(row => `${row.kind}:${row.id}` === target)!;
    const after = now.rows.find(row => `${row.kind}:${row.id}` === target)!;
    assert.notDeepEqual([after.baseMinor, after.outputMinor, after.deductibleMinor], [before.baseMinor, before.outputMinor, before.deductibleMinor], `квартал ${round}: ${kind}`);
  }
  for (const [kind, count] of Object.entries(kinds)) assert.ok(count >= 150, `${kind}: ${count}`);
});
