// The second queue on the one distribution of tax payments: the 130 obligations it settles are counted with the owner's
// facts of the year (casilla 13, the criterion of imputation), the same as the 130 target — the budget and «Обзор» agree.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { setup } from "../server/fixture.ts";

test("уменьшение по графе 13 и критерий «начисление»: строка 130 в бюджете равна начисленному цели 130", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "US", taxKind: "non_eu_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  bb.storage.database().prepare(`INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-08', 'EUR', '1000000', x'00', 'h', x'00', 'p')`).run();
  await call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual", previousNet: { kind: "none" } });
  const third = (await call<CashflowView>("cashflow.view")).taxTarget.quarters[2];
  // 10 000 − 5 % (500) = 9 500 × 20 % = 1 900 − casilla 13 (100) = 1 800; the I and II quarters (no income, the activity
  // start not set) gave −100 € each in casilla 19, deducted now in casilla 15: 1 600.
  assert.equal(third.accruedMinor, "160000");
  const october = await call<BudgetMonthView>("budget.month", { month: "2026-10" });
  assert.deepEqual(october.ES.mandatory.rows.filter(row => row.key.startsWith("130")).map(row => [row.key, row.minor]), [["130:2026-10-20", "160000"]]);
});
