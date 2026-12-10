// Tax audit of 1310a0e3, item 3 (ledger-core-work/tax-audit/audit.md): by «cobros y pagos» (RIRPF art. 7.2.1.º: «podrán
// optar por el criterio de cobros y pagos para imputar temporalmente los ingresos y gastos») an expense counts on the day it
// is paid, not on its invoice's day. 10 000 € received in September; a supplier's invoice of 1 000 € + 210 € IVA dated
// 30.09 paid on 10.10. Model 130 of the III quarter (RIRPF art. 110.1.a; DA 67 LIRPF 2026 — 5 %): 10 000 × 95 % × 20 % =
// 1 900 €. Through the plugin's RPC; synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: TestContext, criterion: "cash" | "accrual", debit: { date: string; amount: string } | null, invoiceDay = "2026-09-30") {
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
    date: invoiceDay, minor: "121000", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  if (debit) {
    const content = `id,date,amount,currency,description\nout1,${debit.date},-${debit.amount},EUR,SYNTHTOOLS SL\n`;
    await s.call("accounts.applyImport", { id: s.account, format: "csv", content,
      confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
    await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "tool", spent: { account: s.account, operationId: "out1" } });
  }
  const quarters = async () => (await s.call("cashflow.view")).taxTarget.quarters.map((row: any) => [row.quarter, row.accruedMinor]);
  const notes = async () => (await s.call("cashflow.view")).taxTarget.notes as string[];
  /** The book of received invoices: each entry's document, IRPF day and sum. */
  const received = async () => {
    await s.call("books.post");
    return (await s.call("books.view", { book: "received", year: 2026, quarter: null })).entries.filter((row: any) => !row.reverses)
      .map((row: any) => [row.document, row.irpf?.date ?? null, row.irpf?.minor ?? null, row.period.quarter, row.vat?.deductibleMinor ?? null]);
  };
  const iva = async (quarter: number) => (await s.call("spainTax.quarter", { year: 2026, quarter })).boxes.filter((row: any) => ["28", "29"].includes(row.box))
    .map((row: any) => row.minor);
  return { ...s, quarters, notes, received, iva };
}

const unconfirmed = (text: string) => text.includes("дата оплаты не подтверждена выпиской");

test("п. 3: кассовый метод — счёт 30.09 оплачен 10.10: аванс 130 за III квартал 1 900 €, расход 1 000 € — в IV квартале; вычет IVA остаётся в III", async t => {
  const s = await stand(t, "cash", { date: "2026-10-10", amount: "1210.00" });
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "190000"]]);
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-10", "100000", 3, "21000"]]);
  // The IVA deduction does not follow the IRPF criterion (item 6): the invoice's quarter, no day of receipt set.
  assert.deepEqual(await s.iva(3), ["100000", "21000"]);
  assert.equal((await s.notes()).filter(unconfirmed).length, 0);
  const books = await s.call("books.reconcile");
  assert.deepEqual([books.ok, books.differences], [true, []]);
});

test("п. 3: частичная оплата — 605,00 из 1 210,00 10.10: половина расхода (500 €) 10.10, остаток 500 € по дате счёта 30.09 с заметкой; III квартал 1 805 €", async t => {
  const s = await stand(t, "cash", { date: "2026-10-10", amount: "605.00" });
  // (10 000 − 500) × 95 % × 20 % = 1 805.
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "180500"]]);
  assert.deepEqual(await s.received(), [["purchase:tool", "2026-10-10", "50000", 3, "21000"], ["unpaid:purchase:tool", "2026-09-30", "50000", 3, null]]);
  assert.deepEqual((await s.notes()).filter(unconfirmed),
    ["Кассовый критерий 2026: расходов без привязанного списания — 1 на 500,00 € (III квартал — 1 на 500,00 €): дата оплаты не подтверждена выпиской, расход взят по дате счёта."]);
});

test("п. 3: оплата раньше счёта — списание 20.09, счёт 05.10: расход в III квартале (1 710 €)", async t => {
  const s = await stand(t, "cash", { date: "2026-09-20", amount: "1210.00" }, "2026-10-05");
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "171000"]]);
  assert.deepEqual((await s.received()).map((row: any) => row.slice(0, 3)), [["purchase:tool", "2026-09-20", "100000"]]);
});

test("п. 3: расход без привязанного списания — по дате счёта (как прежде), заметка с числом и суммой; III квартал 1 710 €", async t => {
  const s = await stand(t, "cash", null);
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "171000"]]);
  assert.deepEqual((await s.notes()).filter(unconfirmed),
    ["Кассовый критерий 2026: расходов без привязанного списания — 1 на 1 000,00 € (III квартал — 1 на 1 000,00 €): дата оплаты не подтверждена выпиской, расход взят по дате счёта."]);
});

test("п. 3: метод начисления — как прежде: расход по дате счёта 30.09, III квартал 1 710 €, заметки о выписке нет", async t => {
  const s = await stand(t, "accrual", { date: "2026-10-10", amount: "1210.00" });
  assert.deepEqual((await s.quarters()).slice(2, 3), [[3, "171000"]]);
  assert.deepEqual((await s.received()).map((row: any) => row.slice(0, 3)), [["purchase:tool", "2026-09-30", "100000"]]);
  assert.equal((await s.notes()).filter(unconfirmed).length, 0);
});

test("п. 3: оплата раньше счёта в поданном квартале — 130 за III квартал записан, затем к счёту 05.10 привязано списание 20.09: III квартал остаётся 1 900 €", async t => {
  const s = await stand(t, "cash", null, "2026-10-05");
  const add = (input: object) => s.call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "biz", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-3", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await add({ kind: "declaration", id: "dec-3", periodId: "per-3t", documentId: "doc-3", model: "130", formVersion: "2026", filingYear: 2026, filingDueOn: null,
    directDebitDueOn: null, deadlineSource: null });
  const third = async () => (await s.quarters()).slice(2, 3);
  assert.deepEqual(await third(), [[3, "190000"]]);
  assert.deepEqual((await s.received()).map((row: any) => row.slice(0, 3)), [["purchase:tool", "2026-10-05", "100000"]]);
  const content = "id,date,amount,currency,description\nout1,2026-09-20,-1210.00,EUR,SYNTHTOOLS SL\n";
  await s.call("accounts.applyImport", { id: s.account, format: "csv", content, confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
  await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "tool", spent: { account: s.account, operationId: "out1" } });
  // The filed quarter keeps its composition; the book reverses the entry of 05.10 and posts the cost on 20.09 (after the filing).
  assert.deepEqual(await third(), [[3, "190000"]]);
  assert.deepEqual((await s.received()).map((row: any) => row.slice(0, 3)), [["purchase:tool", "2026-10-05", "100000"], ["purchase:tool", "2026-09-20", "100000"]]);
  assert.equal((await s.notes()).filter(unconfirmed).length, 0);
});
