import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;

test("cashflow.view: поданная 130 из архива AEAT главнее оценки; связь taxPlanning.matchPayment не даёт двойного счёта", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES",
    purpose: "personal", kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: es });
  const content = ["id,date,amount,currency,description", "tax3,2026-10-20,-2817.85,EUR,Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111"]
    .join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay3", periodId: "p3", declarationId: "d3", documentId: "f3", paidOn: "2026-10-20", minor: "281785", reference: "Recibo" },
  ]) await call("taxArchive.add", record);

  const filed = await call<CashflowView>("cashflow.view");
  assert.deepEqual(filed.taxTarget.quarters.map(row => [row.quarter, row.filedMinor, row.state]),
    [[1, null, "nothing"], [2, null, "nothing"], [3, "281785", "paid"], [4, null, "accruing"]]);
  assert.equal(filed.taxTarget.paidMinor, "281785");
  assert.deepEqual(filed.taxTarget.sources.payments.rows.map(row => row.kind), ["archive"]);

  await call("taxPlanning.matchPayment", { paymentId: "pay3", account: es, operationId: "tax3", reason: "Оплата AEAT по выписке" });
  const linked = await call<CashflowView>("cashflow.view");
  assert.equal(linked.taxTarget.paidMinor, "281785");
  assert.equal(linked.taxTarget.otherPaidMinor, "0");
  assert.deepEqual(linked.taxTarget.sources.payments.rows.map(row => [row.kind, row.minor]), [["archive", "281785"]]);
});
