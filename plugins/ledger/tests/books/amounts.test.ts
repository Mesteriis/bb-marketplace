// Review 2 of K2a, 2: one rule for business shares — a Spanish invoice whose IVA of the business part is deducted whole
// costs, for IRPF, exactly the base of that part; one entry never holds a base of 808,92 and a cost of 808,91.
import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseAmounts } from "../../src/core/books/amounts.ts";
import type { PurchaseDocument } from "../../src/core/books/documents.ts";

const purchase = (base: string, vat: string, percent: number | null, regime: PurchaseDocument["regime"] = "es_vat"): PurchaseDocument => ({ key: "purchase:p",
  kind: "expense", title: "Proveedor", number: "F-1", date: "2026-11-10", supplier: null, minor: (BigInt(base) + BigInt(vat)).toString(), currency: "EUR", euro: null,
  vat: { baseMinor: base, vatMinor: vat, rate: "21", businessPercent: percent, receivedOn: null }, regime, basis: "invoice", compensation: null, asset: null,
  placed: { period303: { year: 2026, quarter: 4 }, date303: "2026-11-10" } });

test("проверка 2 K2a, 2: 940,60 + 197,53 при доле 86 % — база 808,92, к вычету 169,88, расход IRPF 808,92", () => {
  const counted = purchaseAmounts(purchase("94060", "19753", 86), "113813");
  assert.deepEqual([counted.baseMinor, counted.deductibleMinor, counted.costMinor], ["80892", "16988", "80892"]);
});

test("проверка 2 K2a, 2: 123,45 + 25,92 при доле 30 % — база и расход 37,04, к вычету 7,78", () => {
  const counted = purchaseAmounts(purchase("12345", "2592", 30), "14937");
  assert.deepEqual([counted.baseMinor, counted.deductibleMinor, counted.costMinor], ["3704", "778", "3704"]);
});

test("проверка 2 K2a, 3: услуга из Ирландии 500,00 € при доле 50 % — самоначислено 105,00, к вычету 52,50, расход IRPF 250,00", () => {
  const counted = purchaseAmounts({ ...purchase("50000", "0", 50, "eu_reverse"), minor: "50000" }, "50000");
  assert.deepEqual([counted.baseMinor, counted.quotaMinor, counted.deductibleMinor, counted.costMinor], ["50000", "10500", "5250", "25000"]);
});
