// K2a, review 1: the books are a second, independent count. src/core/books and src/adapters/bb/books never import what
// counts the sums of 303, 349, 130 or 100 (types only are allowed); what they share with the calculations is named here
// and in the spec: the documents, which of them are one, and placement by the filings' lists.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** Modules that count sums: nothing but types may come from them. */
const counting = [
  "src/core/spain-tax/quarter.ts", // vatQuarter, purchaseRows, quotaOf — 303
  "src/core/spain-tax/form349.ts", // form349Of — 349
  "src/core/spain-tax/clients.ts", // clientTreatment — the calculation's regime of a sale
  "src/core/spain-tax/invoices.ts#values-but-invoiceId", // invoiceHint — the calculation's guess of a regime
  "src/core/cashflow/tax.ts", // computeYear, yearTaxTarget, yearTotals — 130
  "src/core/irpf/deductions.ts", // irpfDeductions — the IRPF costs
  "src/core/irpf/assets.ts", // depreciationOf, depreciationThrough, writeOffs
  "src/core/irpf/annual.ts", // annualEstimate — 100
  "src/core/settlements/income.ts", // incomeShares — income by collections
  "src/core/invoices/model.ts", // vatSalesOf, lineQuota, lineVatOf, rectificationAmount — the invoice's sums for 303
  "src/adapters/bb/spain-tax/service.ts", // liveQuarterFrom, quarterFrom
  "src/adapters/bb/spain-tax/manual-sales.ts", // manualTaxRows — corrections' quotas
  "src/adapters/bb/settlements/receivables.ts", // ivaIncome
  "src/adapters/bb/irpf/service.ts", // the year's IRPF
  "src/adapters/bb/cashflow/source.ts",
].map(path => path.split("#")[0]);
/** Allowed value imports from modules that also count: data and identity only. */
const allowed: Record<string, readonly string[]> = {
  "src/core/spain-tax/invoices.ts": ["invoiceId"],
  "src/core/irpf/low-value.ts": ["lawRules"],
};

function files(directory: string): string[] {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name))
    : entry.name.endsWith(".ts") || entry.name.endsWith(".tsx") ? [join(directory, entry.name)] : []);
}

test("K2a, проверка 1: книги не импортируют функции расчёта сумм 303, 349, 130 и 100 — только типы, документы и размещение", () => {
  const found: string[] = [];
  const shared = new Set<string>();
  for (const file of [...files("src/core/books"), ...files("src/adapters/bb/books")]) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(/import\s+(type\s+)?([\s\S]*?)\s+from\s+"([^"]+)"/gu)) {
      const [, typeOnly, names, path] = match;
      if (!path.startsWith(".")) continue;
      const target = relative(root, resolve(root, dirname(file), path));
      const values = typeOnly ? [] : (/\{([\s\S]*)\}/u.exec(names)?.[1] ?? names).split(",").map(name => name.trim()).filter(name => name && !name.startsWith("type "));
      if (!values.length) continue;
      if (counting.includes(target) && !allowed[target]) found.push(`${file}: ${values.join(", ")} из ${target}`);
      if (allowed[target]) for (const name of values) if (!allowed[target].includes(name)) found.push(`${file}: ${name} из ${target}`);
      if (!target.startsWith("src/core/books") && !target.startsWith("src/adapters/bb/books")) for (const name of values) shared.add(`${target}#${name}`);
    }
  }
  assert.deepEqual(found, []);
  // What is shared — documents, identity, placement, norm data, text — exactly this list (named in the spec, §2).
  assert.deepEqual([...shared].sort(), [
    "src/adapters/bb/backup/integrity.ts#parseJson", "src/adapters/bb/backup/integrity.ts#requireIntegrity",
    "src/adapters/bb/expenses/marks.ts#openExpenseMarks", "src/adapters/bb/export/xlsx.ts#writeXlsx",
    "src/adapters/bb/invoices/catalog.ts#readInvoiceCatalog", "src/adapters/bb/invoices/parties.ts#partySnapshots",
    "src/adapters/bb/registry/migration.ts#registryTransaction",
    "src/adapters/bb/settlements/register.ts#invoicesOutOfDebt", "src/adapters/bb/settlements/register.ts#settlementDocuments",
    // FX income, slice 3: the register's record of a receipt in EUR of an invoice in another currency and the split of the
    // bank's euros over what it paid — the register's own data, no sum of 303, 349, 130 or 100.
    "src/adapters/bb/settlements/schema.ts#settlementPaymentsTable",
    "src/adapters/bb/spain-tax/placed-sales.ts#filings", "src/adapters/bb/spain-tax/placed-sales.ts#placePurchase",
    "src/adapters/bb/spain-tax/placed-sales.ts#placePurchase349", "src/adapters/bb/spain-tax/placed-sales.ts#placeSales",
    // Tax audit item 6: a purchase's IVA day (the day its invoice was received, art. 99.Cuatro LIVA) — placement, no sum.
    "src/adapters/bb/spain-tax/placed-sales.ts#purchaseDay",
    // FX income, slice 3: the owner's rate of an invoice in another currency — the owner's word, read by both, counted by neither.
    "src/adapters/bb/spain-tax/sale-rates.ts#readSaleRates",
    "src/adapters/bb/spain-tax/schema.ts#spainJournalTable",
    "src/core/irpf/groups.ts#assetGroups", "src/core/irpf/low-value.ts#lawRules",
    // K2b: the register's payments as it derives them from its documents, posted or not (the same moves it posts).
    "src/core/settlements/contract.ts#settlementPayment", "src/core/settlements/payment.ts#euroShares",
    "src/core/settlements/posting.ts#movesOf",
    "src/core/spain-tax/invoices.ts#invoiceId", "src/core/spain-tax/placement.ts#deductionDay", "src/core/spain-tax/places.ts#isEuCountry", "src/core/spain-tax/purchases.ts#matchDebits",
    // ECB rate slice: the owner's rate of a sale turned into EUR — one conversion for 303, the books and IRPF alike.
    "src/core/spain-tax/sale-rate.ts#saleEuro",
    "src/core/spain-tax/scope.ts#outsideExpenseKinds", "src/core/spain-tax/suppliers.ts#supplierKey", "src/core/spain-tax/suppliers.ts#supplierTitle",
    "src/core/spain-tax/text.ts#euro", "src/core/spain-tax/text.ts#romanQuarter",
  ]);
});
