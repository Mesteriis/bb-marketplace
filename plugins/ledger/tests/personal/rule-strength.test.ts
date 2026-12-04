import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// Review 2, Н-2: a rule «обмен валюты» repainted a client's payment matched to an invoice and took the autónomo's income
// away. A rule does not reach what the reconciliations decided: the order is transfer > the owner > reconciliations > rule.
test("правило «Обмен валюты» не трогает оплату клиента из сверки; предпросмотр называет исключённые", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description", "c0,2026-11-05,2000.00,EUR,Transferencia de SYNTHETIC SIDOROV",
    "x1,2026-11-06,1050.00,EUR,Transferencia de SYNTHETIC SIDOROV", "x2,2026-11-07,500.00,EUR,Transferencia de SYNTHETIC SIDOROV"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  bb.storage.database().prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, "c0", "synthetic-archive", 2026, "7", "200000", "0", "synthetic-token", "{}");
  const income = async () => (await call<BudgetMonthView>("budget.month", { month: "2026-11" })).ES.income.actualMinor;
  assert.equal(await income(), "355000");

  const rule = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  await call("personal.createRule", { id: rule, match: { kind: "contains", text: "SIDOROV" }, action: { sphere: "exchange" } });
  const shown = await call<{ count: number; token: string; excluded: { reason: string; count: number }[] }>("personal.previewRule", { id: rule });
  assert.deepEqual([shown.count, shown.excluded], [2, [{ reason: "client_payment", count: 1 }]]);
  assert.deepEqual(await call("personal.applyRule", { id: rule, confirmation: shown.token }), { ruleId: rule, changed: 2 });
  const { rows } = await call<{ rows: { id: string; sphere: string; category: string | null }[] }>("personal.operations");
  assert.deepEqual(rows.map(row => [row.id, row.sphere, row.category]).sort(),
    [["c0", "business", "income-clients"], ["x1", "exchange", null], ["x2", "exchange", null]]);
  // The client's payment stays income of the month; the exchanged money is not.
  assert.equal(await income(), "200000");
});

// Review 3, Н-1: a reconciliation keeps only the sphere; a rule's category labels an operation linked to a Ledger expense
// as it did before F1.
test("правило «Продукты» на операции, связанной с расходом Ledger, даёт категорию, как до F1", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description", "m1,2026-11-05,-42.50,EUR,MERCADONA SINTESIS",
    "m2,2026-11-06,-12.00,EUR,MERCADONA SINTESIS"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  bb.storage.database().prepare("INSERT INTO ledger_expenses VALUES (?, ?, ?)").run("_general", "exp-synthetic", JSON.stringify({
    projectId: "_general", id: "exp-synthetic", supplier: "MERCADONA SINTESIS", category: "other", date: "2026-11-05", minor: "4250",
    currency: "EUR", basis: "Synthetic", vat: { baseMinor: "4250", rate: "0", vatMinor: "0" } }));
  bb.storage.database().prepare("INSERT INTO ledger_expense_marks VALUES (?, ?, ?)")
    .run("_general", "exp-synthetic", JSON.stringify({ compensation: { state: "none" }, spent: { account: id, operationId: "m1" } }));
  const rows = async () => (await call<{ rows: { id: string; sphere: string; category: string | null; source: string }[] }>("personal.operations"))
    .rows.map(row => [row.id, row.sphere, row.category, row.source]).sort();

  const groceries = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
  await call("personal.createRule", { id: groceries, match: { kind: "contains", text: "MERCADONA" }, action: { category: "groceries" } });
  const shown = await call<{ count: number; token: string; excluded: unknown[] }>("personal.previewRule", { id: groceries });
  assert.deepEqual([shown.count, shown.excluded], [2, []]);
  await call("personal.applyRule", { id: groceries, confirmation: shown.token });
  assert.deepEqual(await rows(), [["m1", "personal", "groceries", "rule"], ["m2", "personal", "groceries", "rule"]]);
});
