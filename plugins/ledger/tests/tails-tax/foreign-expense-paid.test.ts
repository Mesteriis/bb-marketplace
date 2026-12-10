// Old tails of the tax audit, item 2 (review-b: «расход в валюте, оплаченный EUR-списанием: одно правило доли для книги и
// для irpf.deductions»). By «cobros y pagos» (RIRPF art. 7.2.1.º) an expense counts on the day it is paid. An invoice of
// 1 000,00 USD dated 30.09.2026 at the rate 0,9 (900,00 €) is paid by one EUR debit of 880,00 € on 10.10.2026: the debit
// settles the invoice — its EUR sum differs from the invoice's rate by the bank's exchange, it is not a part payment. The
// whole 900,00 € is a cost of 10.10 (IV quarter) in the books and in the IRPF deductions alike; nothing is left «unpaid»
// on 30.09. The base is the invoice at the owner's rate, as the expense form records it (art. 79.Once LIVA: «se aplicará el
// tipo de cambio vendedor, fijado por el Banco de España, que esté vigente en el momento del devengo»). A EUR invoice paid in part keeps its share (tax audit item 3, cash-expense-day.test.ts). Synthetic data, RPC.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("хвост 2: счёт 1 000 USD (900 €) 30.09 оплачен EUR-списанием 880 € 10.10 — книга и вычеты IRPF: 900 € на 10.10, остатка «не оплачено» нет", async t => {
  const s = await settlementStand(t, [], "2026-10-25T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "cash" });
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "cloud", supplier: "SYNTH CLOUD INC", category: "other",
    date: "2026-09-30", minor: "100000", currency: "USD", basis: "Cloud (sintética)", fx: { rate: "0.9", on: "2026-09-30", source: "Banco de España (синтетика)" } } });
  const content = "id,date,amount,currency,description\nout1,2026-10-10,-880.00,EUR,SYNTH CLOUD INC\n";
  await s.call("accounts.applyImport", { id: s.account, format: "csv", content,
    confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
  await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "cloud", spent: { account: s.account, operationId: "out1" } });

  // 303 of the III quarter: the base at the owner's devengo rate (art. 79.Once LIVA), not the bank's EUR sum.
  const third = (await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).rows.filter((row: any) => row.kind === "purchase")
    .map((row: any) => [row.id, row.date, row.baseMinor]);
  assert.deepEqual(third, [["cloud", "2026-09-30", "90000"]]);
  const deductions = (await s.call("irpf.deductions", { year: 2026 })).rows.filter((row: any) => row.id.endsWith("cloud"))
    .map((row: any) => [row.id, row.date, row.quarter, row.irpfMinor]);
  assert.deepEqual(deductions, [["cloud", "2026-10-10", 4, "90000"]]);
  await s.call("books.post");
  const book = (await s.call("books.view", { book: "received", year: 2026, quarter: null })).entries.filter((row: any) => !row.reverses)
    .map((row: any) => [row.document, row.irpf?.date ?? null, row.irpf?.minor ?? null]);
  assert.deepEqual(book, [["purchase:cloud", "2026-10-10", "90000"]]);
  const notes = (await s.call("cashflow.view")).taxTarget.notes as string[];
  assert.equal(notes.filter(text => text.includes("дата оплаты не подтверждена выпиской")).length, 0);
  const check = await s.call("books.reconcile");
  assert.deepEqual([check.ok, check.differences], [true, []]);
});
