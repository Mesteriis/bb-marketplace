// Old tails of the tax audit, item 2, after review 1 of move 1 — the two taxes apart.
// 303: an invoice in another currency is based at the owner's rate of the devengo day, as the expense form records it
// (art. 79.Once LIVA: «se aplicará el tipo de cambio vendedor, fijado por el Banco de España, que esté vigente en el
// momento del devengo»). IRPF and the books' IRPF part: the euros the bank debit paid, as before move 1 — which rate an
// expense takes for IRPF and what the exchange difference is, is the accountant's question № 5 (tails2/
// accountant-questions.md); without a linked EUR debit the expense is not deducted (by cash, RIRPF art. 7.2.1.º: «cobros y
// pagos», not before it is paid). An invoice of 1 000,00 USD dated 30.09.2026 at the owner's rate 0,9 (900,00 €). Synthetic, RPC.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function usdInvoice(t: TestContext, debit: string | null) {
  const s = await settlementStand(t, [], "2026-10-25T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "cash" });
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "cloud", supplier: "SYNTH CLOUD INC", category: "other",
    date: "2026-09-30", minor: "100000", currency: "USD", basis: "Cloud (sintética)", fx: { rate: "0.9", on: "2026-09-30", source: "Banco de España (синтетика)" } } });
  if (debit) {
    const content = `id,date,amount,currency,description\nout1,2026-10-10,-${debit},EUR,SYNTH CLOUD INC\n`;
    await s.call("accounts.applyImport", { id: s.account, format: "csv", content,
      confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
    await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "cloud", spent: { account: s.account, operationId: "out1" } });
  }
  const base303 = async () => (await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).rows.filter((row: any) => row.kind === "purchase")
    .map((row: any) => [row.id, row.date, row.baseMinor]);
  const deductions = async () => {
    const view = await s.call("irpf.deductions", { year: 2026 });
    return { rows: view.rows.filter((row: any) => row.id.endsWith("cloud")).map((row: any) => [row.id, row.date, row.irpfMinor]), issues: view.issues };
  };
  const book = async () => {
    await s.call("books.post");
    return (await s.call("books.view", { book: "received", year: 2026, quarter: null })).entries.filter((row: any) => !row.reverses)
      .map((row: any) => [row.document, row.vat?.baseMinor ?? null, row.irpf?.date ?? null, row.irpf?.minor ?? null]);
  };
  const reconciled = async () => { const check = await s.call("books.reconcile"); return [check.ok, check.differences]; };
  return { ...s, base303, deductions, book, reconciled };
}

test("хвост 2: 1 000 USD по курсу 0,9, EUR-списание 880 € 10.10 — 303: база 900; IRPF и книга: 880 на 10.10", async t => {
  const s = await usdInvoice(t, "880.00");
  assert.deepEqual(await s.base303(), [["cloud", "2026-09-30", "90000"]]);
  assert.deepEqual((await s.deductions()).rows, [["cloud", "2026-10-10", "88000"]]);
  assert.deepEqual(await s.book(), [["purchase:cloud", "90000", "2026-10-10", "88000"]]);
  assert.deepEqual(await s.reconciled(), [true, []]);
});

test("хвост 2: 1 000 USD по курсу 0,9 без списания — 303: база 900; IRPF не вычитает (как до хода 1), книга без части IRPF", async t => {
  const s = await usdInvoice(t, null);
  assert.deepEqual(await s.base303(), [["cloud", "2026-09-30", "90000"]]);
  const deductions = await s.deductions();
  assert.deepEqual(deductions.rows, [["cloud", "2026-09-30", null]]);
  assert.ok(deductions.issues.includes("Счета в валюте без суммы в EUR: 1 — не вычтены."), JSON.stringify(deductions.issues));
  assert.deepEqual(await s.book(), [["purchase:cloud", "90000", null, null]]);
  assert.deepEqual(await s.reconciled(), [true, []]);
});

// Review 1 of move 1, item 4 — today's behaviour, not changed (accountant's question № 6): an EUR debit of an invoice in
// another currency is its whole payment, whatever part of the invoice's euros it is; the IRPF expense is that debit.
test("хвост 2: частичное EUR-списание 450 € по счёту 1 000 USD (900 €) — считается полной оплатой: IRPF 450 на 10.10, остатка «не оплачено» нет", async t => {
  const s = await usdInvoice(t, "450.00");
  assert.deepEqual(await s.base303(), [["cloud", "2026-09-30", "90000"]]);
  assert.deepEqual((await s.deductions()).rows, [["cloud", "2026-10-10", "45000"]]);
  assert.deepEqual(await s.book(), [["purchase:cloud", "90000", "2026-10-10", "45000"]]);
});
