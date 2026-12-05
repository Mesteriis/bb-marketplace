// Audit (installed version, tech № 4): moving an expense carries the owner's tax decisions with it, both ways.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InvoiceView, VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
test("решение eu_charged переносится с расходом из _general в проект и обратно; вычет остаётся 0", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  for (const row of [{ kind: "business", id: "business", name: "Синтетическое дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
    { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" }]) await call("registry.add", row);
  const expense = { projectId: "_general", id: "m1", supplier: "SYNTHMIND IRELAND LTD", category: "ai_subscription", date: "2026-11-05",
    minor: "12100", currency: "EUR", basis: "Suscripción", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } };
  await call("expenses.create", { expense, clientId: null });
  const decision = { projectId: "_general", expenseId: "m1", regime: "eu_charged", supplierName: "Synthmind Ireland Ltd", country: "IE",
    vatNumber: null, reference: "SM-1" };
  await call("spainTax.classifyInvoice", decision);
  const state = async () => {
    const { rows } = await call<{ rows: InvoiceView[] }>("spainTax.invoices", { year: 2026 });
    const quarter = await call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
    return [rows.map(row => [row.projectId, row.decision?.regime ?? null]), quarter.rows.filter(row => row.id === "m1").map(row => [row.treatment, row.deductibleMinor])];
  };
  assert.deepEqual(await state(), [[["_general", "eu_charged"]], [["eu_charged", "0"]]]);
  await call("expenses.update", { projectId: "_general", expenseId: "m1", expense: { ...expense, projectId: "project-p" }, clientId: null });
  assert.deepEqual(await state(), [[["project-p", "eu_charged"]], [["eu_charged", "0"]]]);
  await call("expenses.update", { projectId: "project-p", expenseId: "m1", expense, clientId: null });
  assert.deepEqual(await state(), [[["_general", "eu_charged"]], [["eu_charged", "0"]]]);
});
