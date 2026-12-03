import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { setup } from "../server/fixture.ts";

const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const esAccount = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], requisites: sepa };
const ruAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;

test("cashflow.view: остатки по регионам, налоговый платёж BBVA — «Налоги и сборы» и внесённый аванс; без сеанса — отказ", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", esAccount);
  const { id: ru } = await call<{ id: string }>("accounts.create", ruAccount);
  const content = ["id,date,amount,currency,description",
    "tax1,2026-10-20,-1500.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111 · NRC. 0000AAAA1111",
    "c1,2026-11-12,-3.50,EUR,Café Síntesis"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  const db = bb.storage.database();
  db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)")
    .run(es, "EUR", "main", "2026-11-20", "500000");
  db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)")
    .run(ru, "RUB", "main", "2026-12-02", "9000000");

  const { rows } = await call<{ rows: { id: string; sphere: string; category: string | null }[] }>("personal.operations");
  assert.deepEqual(rows.filter(row => row.id === "tax1").map(row => [row.sphere, row.category]), [["business", "taxes"]]);

  const before = await call<CashflowView>("cashflow.view");
  assert.equal(before.taxTarget.regime.method, "simplified");
  assert.equal(before.taxTarget.regime.confirmed, false);
  db.prepare("INSERT INTO ledger_tax_planning_profiles (id, taxpayer_id, family, body) VALUES (?, ?, ?, ?)").run("irpf-1", "biz", "irpf",
    JSON.stringify({ id: "irpf-1", taxpayerId: "biz", startsOn: "2026-06-02", endsBefore: null,
      regime: { rule: "irpf-direct", territory: "common", method: "simplified", activity: "professional" },
      verification: { checkedOn: "2026-06-05", gestor: "Синтетическая gestoría", reference: "Modelo 036" } }));
  const view = await call<CashflowView>("cashflow.view");
  assert.deepEqual(view.taxTarget.regime, { method: "simplified", startsOn: "2026-06-02", confirmed: true,
    source: "Профиль IRPF «Налогового планирования»: estimación directa simplificada с 02.06.2026, подтверждён 05.06.2026: Синтетическая gestoría, Modelo 036." });
  assert.equal(view.today, "2026-12-03");
  assert.deepEqual(view.spain.totals, [{ currency: "EUR", minor: "500000", partial: false }]);
  assert.deepEqual(view.spain.lines.map(row => [row.minor, row.on, row.stale]), [["500000", "2026-11-20", true]]);
  assert.deepEqual(view.russia.totals, [{ currency: "RUB", minor: "9000000", partial: false }]);
  // Nothing accrued: the BBVA tax payment is not an advance of 130, it is shown apart.
  assert.equal(view.taxTarget.paidMinor, "0");
  assert.equal(view.taxTarget.otherPaidMinor, "150000");
  assert.deepEqual(view.taxTarget.sources.payments.rows.map(row => [row.kind, row.deadline]), [["other", null]]);
  // A personal coffee is neither income nor a deduction.
  assert.equal(view.taxTarget.expensesMinor, "0");

  await post("/owner/revoke", token);
  await assert.rejects(rpc("cashflow.view", { token }), { code: "forbidden", message: sessionRefusedMessage });
});
