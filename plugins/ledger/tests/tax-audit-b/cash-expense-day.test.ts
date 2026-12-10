// Tax audit of 1310a0e3, item 3 (ledger-core-work/tax-audit/audit.md): by «cobros y pagos» (RIRPF art. 7.2.1.º: «podrán
// optar por el criterio de cobros y pagos para imputar temporalmente los ingresos y gastos») an expense counts on the day it
// is paid, not on its invoice's day. 10 000 € received in September; a supplier's invoice of 1 000 € + 210 € IVA dated
// 30.09 paid on 10.10. Model 130 of the III quarter (RIRPF art. 110.1.a; DA 67 LIRPF 2026 — 5 %): 10 000 × 95 % × 20 % =
// 1 900 €. Through the plugin's RPC; synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: TestContext, criterion: "cash" | "accrual", debit: { date: string; amount: string } | null) {
  const s = await settlementStand(t, [{ id: "in1", date: "2026-09-15", amount: "10000.00" }], "2026-10-25T10:00:00Z");
  const db = s.bb.storage.database() as any;
  // The activity from 01.07.2026: no earlier quarter of the year; last year's profit above any reduction (art. 110.3.c).
  db.prepare("INSERT INTO ledger_tax_planning_profiles (id, taxpayer_id, family, body) VALUES (?, ?, ?, ?)").run("irpf-1", "biz", "irpf",
    JSON.stringify({ id: "irpf-1", taxpayerId: "biz", startsOn: "2026-07-01", endsBefore: null, regime: { rule: "irpf-direct", territory: "common",
      method: "simplified", activity: "professional" }, verification: { checkedOn: "2026-07-01", gestor: "Синтетическая gestoría", reference: "Modelo 036" } }));
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: criterion, previousNet: { kind: "amount", minor: "3000000" } });
  const invoice = await s.issue("2026-09-01", [{ description: "Servicios septiembre", minor: "1000000" }]);
  await s.pay("in1", [{ invoiceId: invoice.id, minor: "1000000" }]);
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-09-30", minor: "121000", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  if (debit) {
    const content = `id,date,amount,currency,description\nout1,${debit.date},-${debit.amount},EUR,SYNTHTOOLS SL\n`;
    await s.call("accounts.applyImport", { id: s.account, format: "csv", content,
      confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
    await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "tool", spent: { account: s.account, operationId: "out1" } });
  }
  const quarters = async () => (await s.call("cashflow.view")).taxTarget.quarters.map((row: any) => [row.quarter, row.accruedMinor]);
  return { ...s, quarters };
}

// Not fixed yet (report-b.md, item 3): the link of an expense to its debit carries no day, the books count the IRPF expense
// on the invoice's day. Runs and shows the difference (1 710 € on 1310a0e3) without failing the suite until the fix.
test("п. 3: кассовый метод — счёт 30.09 оплачен 10.10: аванс 130 за III квартал 1 900 €, расход — в IV квартале",
  { todo: "аудит п. 3: день оплаты расхода при «cobros y pagos» — не исправлено" }, async t => {
  const s = await stand(t, "cash", { date: "2026-10-10", amount: "1210.00" });
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "190000"]]);
});
