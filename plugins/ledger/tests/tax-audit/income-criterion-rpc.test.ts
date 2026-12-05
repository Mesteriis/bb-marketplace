// Tax audit № 6 through the server: the criterion saved in «Решения года» reaches the tax target of «Обзор».
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { setup } from "../server/fixture.ts";

test("критерий «начисление» из «Решений года»: счёт ноября без оплаты — доход 2026; «не задано» — прежние 0 €", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  bb.storage.database().prepare(`INSERT INTO imported_invoices VALUES ('arch', 2026, 7, '2026-11', 'EUR', '500000', x'00', 'h', x'00', 'p')`).run();
  const before = (await call<CashflowView>("cashflow.view")).taxTarget;
  assert.equal(before.incomeMinor, "0");
  assert.ok(before.notes.some(note => note.startsWith("Критерий признания доходов 2026 не задан")));
  await call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const after = (await call<CashflowView>("cashflow.view")).taxTarget;
  assert.equal(after.incomeMinor, "500000");
  assert.deepEqual(after.sources.income.rows.map(row => [row.date, row.minor]), [["2026-11-30", "500000"]]);
});
