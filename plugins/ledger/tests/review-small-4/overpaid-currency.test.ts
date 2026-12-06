// Small slice 4 (review of small slice 3, finding 4): an overpayment in a currency other than EUR is never added up as €.
// Ledger does not make one today (an invoice with Spanish IVA is issued in EUR only) — a guard for the day it does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { yearTaxTarget, type CashOperation, type TaxRegime } from "../../src/core/cashflow/tax.ts";
import { overpaidByContract, overpaidContractNote, overpaidVatNote } from "../../src/core/settlements/overpaid.ts";
import { advanceWithVat } from "../../src/adapters/bb/invoices/billing-vat.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

const row = (currency: string, minor: string, contractId = "deal") => ({ contractId, invoiceIds: ["manual:x"], date: "2026-11-20", currency, minor });

test("суммы переплаты — по договору и валюте; текст не в EUR называет валюту, не «€»", () => {
  assert.deepEqual(overpaidByContract([row("EUR", "10000"), row("USD", "50000"), row("EUR", "5000"), row("EUR", "100", "alpha")]),
    [["alpha", "EUR", 100n], ["deal", "EUR", 15000n], ["deal", "USD", 50000n]]);
  assert.equal(overpaidVatNote("deal", 50000n, "USD"),
    "С переплаты клиента 500,00 USD (договор deal) IVA не начислен: она учтена как доход — аванс или возврат, вопрос бухгалтеру.");
  assert.equal(overpaidContractNote("deal", 50000n, "USD"),
    "Переплата клиента 500,00 USD (договор deal) учтена как доход: аванс или возврат — вопрос бухгалтеру.");
  assert.equal(overpaidContractNote("deal", 15000n, "EUR"),
    "Переплата клиента 150,00 € (договор deal) учтена как доход: аванс или возврат — вопрос бухгалтеру.");
});

test("цель 130: переплата в поступлении не в EUR не складывается в «€»", () => {
  const regime: TaxRegime = { method: "simplified", activity: "professional", startsOn: "2026-01-01", source: "Синтетика", confirmed: false };
  const op = (id: string, currency: string, overpaidMinor: string): CashOperation => ({ account: "acc", id, date: "2026-11-20", minor: "100000",
    currency, description: id, accountTitle: "Synthetic", region: "ES", sphere: "business", category: null, source: "owner", invoice: { id },
    expense: null, subscription: null, overpaidMinor });
  const target = yearTaxTarget({ today: "2026-12-04", operations: [op("eur", "EUR", "2000"), op("usd", "USD", "50000")], subscriptions: new Map(),
    archivePayments: [], regime });
  assert.deepEqual(target.notes.filter(note => note.startsWith("Переплата") || note.startsWith("Оплаты клиентов не в EUR")),
    ["Оплаты клиентов не в EUR не учтены: 1.", "Переплата клиента 20,00 € учтена как доход: аванс или возврат — вопрос бухгалтеру."]);
});

test("аванс договора в USD не гасится переплатой в EUR: заметка об авансе остаётся", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const advance = { id: "a", kind: "advance", clientId: "client", contractId: "deal", currency: "USD", date: "2026-11-20", invoiceId: null, document: "d",
    minor: "-50000", reverses: null };
  assert.deepEqual(advanceWithVat(db, [advance] as never, [row("EUR", "50000")]), ["deal"]);
  assert.deepEqual(advanceWithVat(db, [advance] as never, [row("USD", "50000")]), []);
});
