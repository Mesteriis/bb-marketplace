// Review 2 of the second queue, finding 6: when the owner's word takes a debit of the same sum and date as an archive payment
// without its bank line, both terms show a visible «проверьте» line in the budget — the one he chose and the one the archive
// paid.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleTaxObligations, type TaxObligation } from "../../src/core/taxes/settlement.ts";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

const quarterly = (model: "303" | "130", quarter: number, minor: string): TaxObligation =>
  ({ key: `${model}:2026:${quarter}`, model, year: 2026, quarter, filed: false, instalments: [{ opensOn: "2026-10-01", dueOn: "2026-10-20", minor }] });

test("ядро: у срока, оплаченного платежом архива без связи, тоже заметка о сходстве", () => {
  const result = settleTaxObligations({ obligations: [quarterly("303", 3, "21000"), quarterly("130", 3, "21000")],
    bank: [{ account: "A", id: "d1", date: "2026-10-20", minor: "21000" }],
    archive: [{ id: "p1", model: "303", year: 2026, quarter: 3, paidOn: "2026-10-19", minor: "21000", bank: null }],
    links: [{ obligation: "130:2026:3", debits: [{ account: "A", id: "d1" }] }] });
  const vat = result.obligations.find(row => row.key === "303:2026:3")!;
  assert.deepEqual([vat.status, vat.reason], ["paid",
    "платёж архива AEAT без связи с выпиской той же суммы и даты, что и списание, выбранное вами для 130:2026:3, — проверьте, что он оплатил этот срок"]);
});

test("бюджет: слово «18.10 — это II квартал», платёж архива 303 III от 20.10 без связи — у обоих сроков видимая строка «Проверьте»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  for (const [number, month] of [[1, "2026-06"], [2, "2026-09"]] as const) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(number, month);
  }
  const { id: es } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = "id,date,amount,currency,description\nt1,2026-10-18,-210.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  const preview = await call("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  await call("budget.taxLink", { obligation: "303:2026:2", debits: [{ account: es, id: "t1" }] });
  const pdf = Buffer.from("%PDF-1").toString("base64");
  await call("taxArchive.add", { kind: "period", id: "per-q3", taxpayerId: "tp", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: "doc-q3", periodId: "per-q3", name: "q3.pdf", contentType: "application/pdf", issuedOn: "2026-10-20", contentBase64: pdf });
  await call("taxArchive.add", { kind: "declaration", id: "dec-q3", periodId: "per-q3", documentId: "doc-q3", model: "303", formVersion: "2026",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await call("taxArchive.add", { kind: "payment", id: "pay-q3", periodId: "per-q3", declarationId: "dec-q3", documentId: "doc-q3", paidOn: "2026-10-20", minor: "21000", reference: "Recibo" });
  const row = async (month: string, key: string) => (await call<BudgetMonthView>("budget.month", { month })).ES.mandatory.rows.find(item => item.key === key)!;
  const second = await row("2026-07", "303:2026-07-20");
  const third = await row("2026-10", "303:2026-10-20");
  assert.deepEqual([second.status, third.status], ["paid", "paid"]);
  assert.equal(second.warning, "Выбранное вами списание той же суммы и даты, что и платёж архива AEAT за 303:2026:3 без связи с выпиской, — проверьте, что это не он.");
  assert.equal(third.warning, "Платёж архива AEAT без связи с выпиской той же суммы и даты, что и списание, выбранное вами для 303:2026:2, — проверьте, что он оплатил этот срок.");
});
