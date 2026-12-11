// The source documents of the record books (K2a, review 1), read from the plugin's stores as the documents say them — no
// sum of 303, 349, 130 or 100 is taken: Ledger invoices from the invoices themselves (lines, rates and quotas fixed at issue,
// suplidos, the retention, rectifying invoices, the void); invoices of month calculations and of MacTower, the expenses
// with the debit paying each, the autónomo debits and costs outside IVA, the owner's word on invoices and suppliers, the
// compensation marks, the register's payments, the fixed assets and escaso valor versions, the years' criteria. Shared
// with the calculations, by design and only: which documents are one (the register's duplicates, a debit paying an
// invoice) and the period placement gives each (the filings' lists).
import type { BookClient, BookSources, Placed, PurchaseDocument, PurchaseRegime, SaleDocument, SuplidoDocument } from "../../../core/books/documents.ts";
import type { BookPeriod } from "../../../core/books/model.ts";
import { assetGroups } from "../../../core/irpf/groups.ts";
import { lawRules } from "../../../core/irpf/low-value.ts";
import type { VatClient } from "../../../core/spain-tax/clients.ts";
import { invoiceId, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { matchDebits } from "../../../core/spain-tax/purchases.ts";
import type { VatDebit, VatExpense, VatSale } from "../../../core/spain-tax/quarter.ts";
import { outsideExpenseKinds } from "../../../core/spain-tax/scope.ts";
import { supplierKey, supplierTitle, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import { openExpenseMarks } from "../expenses/marks.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { partySnapshots } from "../invoices/parties.ts";
import { readSaleRates } from "../spain-tax/sale-rates.ts";
import type { IrpfStore } from "../irpf/store.ts";
import { invoicesOutOfDebt, settlementDocuments } from "../settlements/register.ts";
import { movesOf } from "../../../core/settlements/posting.ts";
import { euroShares } from "../../../core/settlements/payment.ts";
import { settlementPayment } from "../../../core/settlements/contract.ts";
import { settlementPaymentsTable } from "../settlements/schema.ts";
import { placePurchase, placePurchase349, placeSales, purchaseDay, type Held, type Lists } from "../spain-tax/placed-sales.ts";

/** What «Налоги Испании» holds as documents (spainTax.bookContext): no sums of its own. */
export type BookContext = {
  lists: Lists; documentSales: readonly VatSale[];
  expenses: readonly VatExpense[]; debits: readonly VatDebit[]; outside: readonly VatDebit[];
  decisions: ReadonlyMap<string, SupplierDecision>; invoices: ReadonlyMap<string, InvoiceDecision>; activityFrom: string | null;
};

const tableExists = (db: ImportDatabase, name: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const quarterOf = (day: string): BookPeriod => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null;
const bookClient = (client: VatClient | null | undefined): BookClient | null => client ? { id: client.id, name: client.name, country: client.country ?? null,
  taxId: client.taxId ?? null, taxKind: client.taxKind ?? null } : null;

/** A quota of a corrected base: the quota fixed at issue for the whole base, otherwise the rate's (half a cent from zero). */
function quotaAt(issuedMinor: string, rate: string | null, issuedQuota: string, base: bigint) {
  if (!rate) return 0n;
  if (base === BigInt(issuedMinor)) return BigInt(issuedQuota);
  const scaled = (base < 0n ? -base : base) * BigInt(rate) + 50n;
  return (base < 0n ? -1n : 1n) * (scaled / 100n);
}

function registryClients(db: ImportDatabase) {
  if (!tableExists(db, "ledger_registry_records")) return { clientOfContract: () => null as VatClient | null };
  const read = (kind: string) => db.prepare("SELECT id, body FROM ledger_registry_records WHERE kind=?").all(kind)
    .map(row => ({ id: String(row.id), body: JSON.parse(String(row.body)) as Record<string, unknown> }));
  const clients = new Map(read("client").map(({ id, body }): [string, VatClient] => [id, { id, name: text(body.legalName) ?? text(body.name) ?? id,
    ...text(body.country) ? { country: text(body.country)! } : {}, ...text(body.taxId) ? { taxId: text(body.taxId)! } : {},
    ...text(body.taxKind) ? { taxKind: text(body.taxKind) as VatClient["taxKind"] } : {} }]));
  const contracts = new Map(read("contract").map(({ id, body }) => [id, text(body.clientId)]));
  return { clientOfContract: (contractId: string) => clients.get(contracts.get(contractId) ?? "") ?? null };
}

type RawSale = Omit<SaleDocument, "placed">;

/** The parts of Ledger invoices: each line (a suplido apart), each rectifying invoice on it, the void of what is left. */
function ledgerInvoices(db: ImportDatabase, outOfDebt: ReadonlySet<string>) {
  const sales: RawSale[] = [];
  const suplidos: SuplidoDocument[] = [];
  if (!tableExists(db, "ledger_invoices")) return { sales, suplidos };
  const catalog = readInvoiceCatalog(db);
  const fixed = partySnapshots(db);
  const { clientOfContract } = registryClients(db);
  const rates = readSaleRates(db);
  for (const invoice of catalog.invoices) {
    const stored = catalog.manual.get(invoice.id);
    if (!stored || invoice.state === "draft" || !invoice.contractId || outOfDebt.has(invoice.id)) continue;
    const client = bookClient(stored.parties?.client ?? fixed.get(invoice.id)?.client ?? clientOfContract(invoice.contractId));
    const date = invoice.operationOn ?? invoice.issuedOn;
    const number = invoice.reference ?? invoice.number;
    let retention = stored.retention ? { rate: stored.retention.rate, minor: stored.retention.minor } : null;
    stored.fields.lines.forEach((line, index) => {
      const key = `${invoice.id}:${index}`;
      if (line.compensationKind === "suplido") {
        suplidos.push({ key, invoice: invoice.id, number, date, currency: invoice.currency, client, description: line.description, minor: line.minor });
        return;
      }
      const fixedVat = stored.vat?.[index];
      const rate = (fixedVat ? fixedVat.rate : line.vat === "domestic" ? line.rate ?? "21" : null) as SaleDocument["rate"];
      const vat = line.vat === "domestic" || line.vat === "eu_b2b" || line.vat === "non_eu" ? line.vat : "client";
      const issuedQuota = fixedVat?.vatMinor ?? null;
      const fx = invoice.currency !== "EUR" ? rates.get(invoice.id) : undefined;
      const part = { invoice: invoice.id, currency: invoice.currency, client, vat, issuedOn: invoice.issuedOn, ...fx ? { fx } : {} } as const;
      sales.push({ ...part, key: `sale:${key}`, number, date, baseMinor: line.minor, rate, quotaMinor: fixedVat?.rate ? issuedQuota : null, origin: null, retention });
      retention = null;
      // Corrections of this line, in order: each takes off its part; the quota is the difference of the line's quotas.
      const parts = (invoice.rectifications ?? []).flatMap(row => row.lines.filter(item => item.index === index)
        .map((item, at) => ({ id: `${key}:rect:${row.id}:${at}`, number: row.reference, on: row.on, minor: BigInt(item.minor) })));
      let current = BigInt(line.minor);
      const left = current + parts.reduce((sum, item) => sum + item.minor, 0n);
      const corrections = [...parts, ...invoice.voided && left > 0n ? [{ id: `${key}:void`, number: invoice.voided.reference ?? number, on: invoice.voided.on, minor: -left }] : []];
      for (const correction of corrections) {
        const next = current + correction.minor;
        const quota = fixedVat?.rate ? quotaAt(line.minor, fixedVat.rate, fixedVat.vatMinor, next) - quotaAt(line.minor, fixedVat.rate, fixedVat.vatMinor, current) : null;
        current = next;
        sales.push({ ...part, key: `sale:${correction.id}`, number: correction.number, date: correction.on, issuedOn: correction.on, baseMinor: correction.minor.toString(),
          rate, quotaMinor: quota === null ? null : quota.toString(), origin: { date }, retention: null });
      }
    });
  }
  return { sales, suplidos };
}

/** Where placement puts each sale for 303 and 349 (the K1 rule): the books never place on their own. */
function placeAll(raw: readonly RawSale[], lists: Lists, held: Held): SaleDocument[] {
  const asVat = (sale: RawSale): VatSale => ({ id: sale.key.slice("sale:".length), number: sale.number, date: sale.date,
    client: sale.client ? { id: sale.client.id, name: sale.client.name, ...sale.client.country ? { country: sale.client.country } : {},
      ...sale.client.taxId ? { taxId: sale.client.taxId } : {}, ...sale.client.taxKind ? { taxKind: sale.client.taxKind as VatClient["taxKind"] } : {} } : null,
    currency: sale.currency, minor: sale.baseMinor, ...sale.vat !== "client" ? { treatment: sale.vat } : {}, ...sale.fx ? { fx: sale.fx } : {} });
  const placed = placeSales(raw.map(sale => ({ sale: asVat(sale), ...sale.origin ? { origin: sale.origin } : {} })), lists, held);
  const byId = new Map<string, VatSale[]>();
  for (const row of placed) {
    const id = row.form === "349" ? row.id.replace(/:349$/u, "") : row.id;
    byId.set(id, [...byId.get(id) ?? [], row]);
  }
  return raw.map(sale => {
    const rows = byId.get(sale.key.slice("sale:".length)) ?? [];
    const for303 = rows.find(row => row.form !== "349") ?? null;
    const for349 = rows.find(row => row.form === "349") ?? (for303 && !for303.form ? for303 : null);
    const period303 = for303 ? for303.late303 ? { year: for303.late303.year, quarter: for303.late303.quarter } : quarterOf(for303.date) : null;
    const filed303 = Boolean(period303 && lists["303"].get(`${period303.year}:${period303.quarter}`)?.has(sale.key));
    const placement: Placed = { period303, date303: for303?.date ?? null, ...for303?.late303 ? { late303: period303! } : {}, ...filed303 ? { filed303 } : {},
      in349: for349 ? { period: quarterOf(for349.date), rectifies: for349.rectifies ? { year: for349.rectifies.year, quarter: for349.rectifies.quarter } : null,
        complementary: for349.late ? { year: for349.late.year, quarter: for349.late.quarter } : null } : null };
    return { ...sale, placed: placement };
  });
}

/** A purchase's placement: 303 by the filings' lists (held by a provisional one), 349 (key I) by its own. */
function placePurchaseDocument(key: string, id: string, date: string, lists: Lists, held: Held): Placed {
  const at = placePurchase(id, date, lists, held);
  const period303 = at ? quarterOf(at) : null;
  const filed303 = Boolean(period303 && lists["303"].get(`${period303.year}:${period303.quarter}`)?.has(key));
  const for349 = placePurchase349(id, date, lists);
  return { period303, date303: at, ...filed303 ? { filed303 } : {},
    in349: for349 ? { period: quarterOf(for349.date), rectifies: null, complementary: for349.late ?? null } : null };
}

/** `store` — the «IRPF» store opened once at the start: a read never opens it again (its opening rewrites old journals). */
export function readBookSources(db: ImportDatabase, store: IrpfStore, context: BookContext, today: string): BookSources {
  const outOfDebt = invoicesOutOfDebt(db);
  const held: Held = new Map();
  const own = ledgerInvoices(db, outOfDebt);
  // Invoices of month calculations and of MacTower: the base their document holds, the client as fixed.
  const documentSales: RawSale[] = context.documentSales.map(sale => {
    const billing = /^.+:\d{4}-\d{2}:\d+$/u.test(sale.id);
    return { key: `sale:${sale.id}`, invoice: billing ? `ledger:${sale.id}` : `imported:${sale.id}`, number: sale.number, date: sale.date, issuedOn: sale.date,
      currency: sale.currency, client: bookClient(sale.client), baseMinor: sale.minor, vat: "client", rate: null, quotaMinor: null, origin: null, retention: null };
  });
  const sales = placeAll([...documentSales, ...own.sales], context.lists, held);

  const storedAssets = store.assets.all();
  const assetOf = new Map(storedAssets.flatMap(asset => asset.source ? [[invoiceId(asset.source), asset.id] as const] : []));
  const marks = openExpenseMarks(db).reader();
  const regimeOf = (decision: SupplierDecision | undefined): PurchaseRegime | null => !decision || decision.place === "unknown" ? null
    : decision.place === "es" ? "no_invoice" : decision.place === "eu" ? "eu_reverse" : "foreign_reverse";
  const decisionOf = (text: string) => {
    const key = supplierKey(text);
    return key ? context.decisions.get(key) : undefined;
  };
  const purchases: PurchaseDocument[] = [];
  for (const expense of context.expenses) {
    if (outsideExpenseKinds.has(expense.category)) continue;
    const key = `purchase:${expense.expenseId}`;
    const decision = context.invoices.get(invoiceId(expense));
    const supplier = decision ? undefined : decisionOf(expense.supplier);
    const mark = marks.view({ projectId: expense.projectId, expenseId: expense.expenseId }).compensation;
    const compensation = mark.state === "invoiced" || (mark.state === "settled" && mark.invoice) ? { state: "invoiced" as const }
      : mark.state === "settled" ? { state: "settled" as const, on: mark.settledOn } : null;
    purchases.push({ key, kind: "expense", title: decision?.supplierName ?? expense.supplier, number: decision?.reference ?? null, date: expense.date,
      supplier: decision ? { name: decision.supplierName, country: decision.country, taxId: decision.vatNumber }
        : supplier ? { name: expense.supplier, country: supplier.country, taxId: supplier.vatNumber } : null,
      minor: expense.minor, currency: expense.currency,
      euro: expense.fx ? { fxRate: expense.fx.rate } : expense.debit?.currency === "EUR" ? { debitMinor: expense.debit.minor } : null,
      paidEuro: expense.debit?.currency === "EUR" ? expense.debit.minor : null,
      vat: expense.vat ? { baseMinor: expense.vat.baseMinor, vatMinor: expense.vat.vatMinor, rate: expense.vat.rate,
        businessPercent: expense.vat.businessPercent ?? null, receivedOn: expense.vat.receivedOn ?? null } : null,
      regime: decision?.regime ?? regimeOf(supplier), basis: decision ? "invoice" : supplier && supplier.place !== "unknown" ? "supplier" : "none",
      compensation, asset: assetOf.get(invoiceId(expense)) ?? null,
      ...expense.debit?.date ? { paid: { date: expense.debit.date, minor: expense.debit.minor, currency: expense.debit.currency } } : {},
      placed: placePurchaseDocument(key, expense.expenseId, purchaseDay(expense.expenseId, expense, context.lists), context.lists, held) });
  }
  for (const debit of context.debits) {
    const key = `purchase:${debit.id}`;
    const supplier = decisionOf(debit.description);
    purchases.push({ key, kind: "debit", title: supplierTitle(debit.description), number: null, date: debit.date,
      supplier: supplier && supplier.place !== "unknown" ? { name: supplierTitle(debit.description), country: supplier.country, taxId: supplier.vatNumber } : null,
      minor: debit.minor, currency: debit.currency, euro: null, vat: null, regime: regimeOf(supplier), basis: supplier && supplier.place !== "unknown" ? "supplier" : "none",
      compensation: null, asset: null, placed: placePurchaseDocument(key, debit.id, debit.date, context.lists, held) });
  }
  // Costs outside IVA (RETA, bank fees): one payment is one cost — a debit a Ledger expense stands behind is that expense.
  const costs = matchDebits(context.expenses.filter(row => !outsideExpenseKinds.has(row.category)), context.outside).debits.map(debit => ({
    key: `${debit.account}:${debit.id}`, title: supplierTitle(debit.description), date: debit.date,
    minor: debit.minor.startsWith("-") ? debit.minor.slice(1) : `-${debit.minor}`, currency: debit.currency }));

  // The register's payments of invoices: per receipt and invoice, what came in net and the bank's fee — as the register
  // derives them from its documents now («регистр = пересчёт из документов»), posted or not (K2b: an archive imported after
  // its receipts were reconciled is income before the next write posts the register).
  const payments = new Map<string, { key: string; invoice: string; date: string; netMinor: bigint; feeMinor: bigint; currency: string }>();
  // The client's money above the invoices (kind «advance», no invoice) with the fee it carried: income of the receipt's
  // day by cash (K2b); a later set-off moves it within the register and is no second receipt.
  const register = settlementDocuments(db);
  const all = movesOf(register.documents).moves.sort((a, b) => a.date.localeCompare(b.date));
  const allReversed = new Set(all.flatMap(move => move.reverses === null ? [] : [move.reverses]));
  const advances = new Map<string, { key: string; clientId: string; date: string; minor: bigint; feeMinor: bigint; currency: string;
    receipt?: { description: string; number: string } }>();
  for (const move of all) {
    if (move.invoiceId !== null || (move.kind !== "advance" && move.kind !== "fee") || move.reverses !== null || allReversed.has(move.id)) continue;
    const key = `${move.document}|${move.contractId}|${move.currency}`;
    const entry = advances.get(key) ?? { key, clientId: move.clientId, date: move.date, minor: 0n, feeMinor: 0n, currency: move.currency };
    if (move.kind === "advance") entry.minor -= BigInt(move.minor);
    else entry.feeMinor -= BigInt(move.minor);
    advances.set(key, entry);
  }
  // A receipt the earlier reconciliation matched to an invoice Ledger does not hold (its archive not loaded): a receipt of
  // the activity all the same — income of its day, whole, as the calculation counted it (K2b).
  for (const orphan of register.orphans) {
    const key = `legacy:${orphan.account}:${orphan.operationId}`;
    advances.set(key, { key, clientId: "", date: orphan.date, minor: BigInt(orphan.netMinor), feeMinor: BigInt(orphan.feeMinor), currency: orphan.currency,
      receipt: { description: orphan.description, number: orphan.number } });
  }
  // The advance set off against an invoice: no receipt, said at a change of the criterion (small slice 8, item 3).
  const offsets = all.filter(move => move.kind === "offset" && move.invoiceId !== null && move.reverses === null && !allReversed.has(move.id))
    .map(move => ({ key: move.id, invoice: move.invoiceId!, date: move.date, minor: (-BigInt(move.minor)).toString(), pool: `${move.contractId}|${move.currency}` }));
  const moves = all.filter(move => (move.kind === "payment" || move.kind === "fee") && move.invoiceId !== null);
  const reversed = new Set(moves.flatMap(move => move.reverses === null ? [] : [move.reverses]));
  for (const move of moves) {
    if (move.reverses !== null || reversed.has(move.id)) continue;
    const key = `${move.document}|${move.invoiceId}`;
    const entry = payments.get(key) ?? { key, invoice: move.invoiceId!, date: move.date, netMinor: 0n, feeMinor: 0n, currency: move.currency };
    // A payment lowers what the client owes: its move is negative.
    if (move.kind === "payment") entry.netMinor -= BigInt(move.minor);
    else entry.feeMinor -= BigInt(move.minor);
    payments.set(key, entry);
  }

  // A receipt in EUR of an invoice in another currency (fx income, slice 3): the bank's euros and fee, split over the
  // invoices it paid and its advance in the proportion of what each took in the contract's currency.
  const converted = new Map<string, { netMinor: string; feeMinor: string }>();
  if (tableExists(db, settlementPaymentsTable)) {
    for (const row of db.prepare(`SELECT body FROM ${settlementPaymentsTable} WHERE json_extract(body, '$.bank') IS NOT NULL`).all()) {
      const payment = settlementPayment.parse(JSON.parse(String(row.body)));
      if (!payment.bank) continue;
      const parts = [...payment.allocations.map(item => ({ key: `${payment.id}|${item.invoiceId}`, minor: item.minor })),
        ...payment.advanceMinor !== "0" ? [{ key: `${payment.id}|${payment.contractId}|${payment.currency}`, minor: payment.advanceMinor }] : []];
      euroShares(payment.bank, payment.netMinor, parts.map(part => part.minor)).forEach((share, index) => converted.set(parts[index].key, share));
    }
  }

  const rules = [...lawRules, ...store.rules.all()].map(rule => ({ id: rule.id, from: rule.appliedFrom ?? rule.from, until: rule.until,
    unitLimitMinor: rule.unitLimitMinor, annualCapMinor: rule.annualCapMinor, priority: rule.priority, groups: rule.sphere.groups,
    condition: rule.sphere.condition }));
  return {
    today, activityFrom: context.activityFrom,
    sales, suplidos: own.suplidos, purchases, costs,
    payments: [...payments.values()].map(row => ({ ...row, netMinor: row.netMinor.toString(), feeMinor: row.feeMinor.toString(),
      ...converted.has(row.key) ? { euro: converted.get(row.key)! } : {} })),
    advances: [...advances.values()].filter(row => row.minor !== 0n || row.feeMinor !== 0n)
      .map(row => ({ ...row, minor: row.minor.toString(), feeMinor: row.feeMinor.toString(), ...converted.has(row.key) ? { euro: converted.get(row.key)! } : {} })),
    offsets,
    assets: storedAssets.map(asset => ({ id: asset.id, title: asset.title, inServiceOn: asset.inServiceOn, costMinor: asset.costMinor, isNew: asset.isNew,
      intangible: Boolean(asset.intangible), group: asset.group, ratePercent: assetGroups[asset.group].ratePercent, writeOff: asset.writeOff?.method ?? null,
      addedAt: asset.addedAt ?? null })),
    rules,
    criteria: new Map(store.years.all().flatMap(row => row.incomeCriterion ? [[row.year, row.incomeCriterion] as const] : [])),
  };
}
