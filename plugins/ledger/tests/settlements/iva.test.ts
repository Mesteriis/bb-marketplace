import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "./fixture.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Sintética 2, 46002 València" };

async function spanishStand(t: TestContext, receipts: { id: string; date: string; amount: string }[]) {
  const stand = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  await stand.call("registry.update", spanish);
  return stand;
}

function incomeRows(view: unknown): { description: string; date: string; minor: string }[] {
  const found: { description: string; date: string; minor: string }[][] = [];
  (function walk(value: unknown) {
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, any>;
    if (record.sources?.income?.rows) found.push(record.sources.income.rows);
    for (const child of Object.values(record)) walk(child);
  })(view);
  // K2b: a source row names the books' document — its counterparty and invoice number, its day (owner's decision 08.12.2026).
  return found.flat().map(({ description, date, minor }) => ({ description, date, minor }));
}

test("счёт с IVA 21 %: строка — база 1 000,00, ставка и IVA 210,00; итог и долг 1 210,00; оплата 1 210,00 закрывает без аванса; 303 — база и квота; доход 130 — 1 000,00", async t => {
  const { call, issue, pay, account } = await spanishStand(t, [{ id: "r1", date: "2026-12-10", amount: "1210.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  assert.deepEqual([invoice.totalMinor, invoice.baseMinor, invoice.lines[0].rate, invoice.lines[0].vatMinor], ["121000", "100000", "21", "21000"]);
  assert.deepEqual(await call("settlements.proposeAllocation", { operation: { account, id: "r1" }, clientId: "client", contractId: "deal", feeMinor: "0" }),
    { allocations: [{ invoiceId: invoice.id, minor: "121000" }], advanceMinor: "0" });
  await pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" }]);
  const quarter = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(quarter.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.treatment, row.baseMinor, row.outputMinor, row.boxes]),
    [["domestic", "100000", "21000", ["07", "09"]]]);
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ description: "Cobro · Cliente sintético · счёт № DEAL/2026/1", date: "2026-12-10", minor: "100000" }]);
});

test("частичные оплаты 605,00 + 605,00 счёта 1 210,00 — доход по 500,00; ставка 10 % — IVA 10 %; ставка фиксируется при выпуске", async t => {
  const { call, issue, pay } = await spanishStand(t, [{ id: "r1", date: "2026-12-10", amount: "605.00" }, { id: "r2", date: "2026-12-12", amount: "605.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "100000" }]);
  // A «by the client» line of a Spanish client takes 21 % at issue.
  assert.deepEqual([invoice.totalMinor, invoice.lines[0].rate], ["121000", "21"]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "60500" }]);
  await pay("r2", [{ invoiceId: invoice.id, minor: "60500" }]);
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ description: "Cobro · Cliente sintético · счёт № DEAL/2026/1", date: "2026-12-10", minor: "50000" },
    { description: "Cobro · Cliente sintético · счёт № DEAL/2026/1", date: "2026-12-12", minor: "50000" }]);
  const reduced = await issue("2026-12-05", [{ description: "Книги", minor: "10000", vat: "domestic", rate: "10" } as never]);
  assert.deepEqual([reduced.totalMinor, reduced.lines[0].vatMinor], ["11000", "1000"]);
  // The client's type changes later: the issued invoices keep their IVA.
  await call("registry.update", { ...spanish, country: "DE", taxId: "DE999999999", taxKind: "eu_business" });
  assert.equal((await call("invoices.get", { id: invoice.id })).invoice.totalMinor, "121000");
});

test("счёт из расчёта месяца испанскому клиенту — итог = расчёт, как в PDF (IVA в K1 не добавляется); в диагностике «выпущен без IVA в итоге»", async t => {
  const stand = await spanishStand(t, []);
  const { call, bb, account } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  const db = bb.storage.database() as unknown as ImportDatabase;
  db.exec("DELETE FROM ledger_invoice_series");
  seedLegacy(db, "deal", account, "mactower");
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await call("registry.add", row);
  createTimeStore(db).insert({ id: "w1", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds: 7200, comment: "" });
  const preview = await call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
  const saved = await call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion: 0, expectedDigest: preview.digest });
  await call("billing.attach", { contractId: "deal", month: "2026-11", version: saved.version, kind: "issued", name: "401.pdf", number: "401",
    issuedOn: "2026-12-01", channel: "Makosh Ledger", reference: "REF-401", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64") });
  const fresh = (await call("invoices.get", { id: "ledger:deal:2026-11:1" })).invoice;
  assert.deepEqual([fresh.totalMinor, fresh.baseMinor, fresh.lines[0].vatMinor], ["9000", undefined, undefined]);
  const check = await call("settlements.check");
  assert.equal(check.ok, true);
  assert.deepEqual(check.withoutVat, ["ledger:deal:2026-11:1", "ledger:deal:2026-10:1", "ledger:deal:2026-09:1", "ledger:deal:2026-08:1", "ledger:deal:2026-07:1",
    "ledger:deal:2026-06:1", `imported:${legacyArchive}:2026:3`, `imported:${legacyArchive}:2026:2`, `imported:${legacyArchive}:2026:1`]);
  // 5 100,00 of the earlier invoices plus 90,00 of the new one, as its PDF says.
  assert.deepEqual((await call("settlements.balances")).map((row: any) => row.minor), ["519000"]);
  void randomUUID;
});

test("пределы: строка и итог не больше 999 999 999,99; не больше 100 строк; максимум проходит через все ответы", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "999999999.99" }], "2026-12-21T10:00:00Z");
  const fields = { clientId: "client", contractId: "deal", issuedOn: "2026-12-01", period: null, currency: "EUR", note: "" };
  const line = (minor: string, extra = {}) => ({ description: "Работы", minor, vat: "client", ...extra });
  for (const lines of [[line("100000000000")], [line("99999999999"), line("1")], Array.from({ length: 101 }, () => line("1")),
    [line("90000000000", { vat: "domestic" })]]) {
    await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { ...fields, lines } }), { code: "invalid" });
  }
  const max = await issue("2026-12-01", [line("99999999999")]);
  await pay("r1", [{ invoiceId: max.id, minor: "99999999999" }]);
  assert.equal((await call("invoices.get", { id: max.id })).restMinor, "0");
  assert.equal((await call("settlements.moves", { clientId: "client" })).moves.length, 2);
  assert.deepEqual((await call("settlements.balances")).map((row: any) => row.minor), ["0"]);
  await call("forecast.view");
  await call("cashflow.view");
});

test("аванс клиента с испанским IVA: переплата 290,00 — аванс, доход 130 по дате поступления целиком (известное ограничение K1), страж предупреждает", async t => {
  const { call, issue, pay } = await spanishStand(t, [{ id: "r1", date: "2026-12-10", amount: "1500.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-29000", advanceMinor: "29000" }]);
  // One receipt: 1 000,00 of the invoice's base plus the whole advance 290,00 (its IVA included) — no refund document in K1.
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ description: "Cobro · Cliente sintético · счёт № DEAL/2026/1", date: "2026-12-10", minor: "100000" },
    { description: "Аванс клиента · Cliente sintético", date: "2026-12-10", minor: "29000" }]);
  const check = await call("settlements.check");
  // Small slice 4: said as the client's money beyond the contract's invoices.
  assert.deepEqual([check.ok, check.clientExcess], [true, [{ contractId: "deal", currency: "EUR", minor: "29000", domestic: true }]]);
});

test("налоговый аудит 18: аванс 121,00 € клиента с испанским IVA — 303 не занижается молча: заметка о сумме сверх выставленного, оценка неполная", async t => {
  const { call, issue, pay } = await spanishStand(t, [{ id: "r1", date: "2026-12-10", amount: "242.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Консультации", minor: "10000", vat: "domestic" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "12100" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.equal(fourth.complete, false);
  // Small slice 4: one note of the client's money beyond the contract's invoices at the quarter's end.
  assert.deepEqual(fourth.issues.filter((issue: string) => issue.includes("не распределёнными по счетам")),
    ["На конец IV квартала 2026 по договору deal остаются не распределёнными по счетам 121,00 EUR клиента: IVA с этой суммы не начислен, "
      + "в доходе 130/100 она учтена. Аванс это (нужен счёт на аванс) или возврат клиенту — вопрос бухгалтеру."]);
  // At the end of the third quarter nothing was received.
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.issues.filter((issue: string) => issue.includes("не распределёнными по счетам")), []);
});

test("налоговый аудит 24: удержание IRPF 15 % по договору — 1 000 + 210 − 150 = 1 060 к оплате; оплата 1 060 закрывает счёт, доход 130 — 1 000", async t => {
  const { call, issue, pay } = await spanishStand(t, [{ id: "r1", date: "2026-12-10", amount: "1060.00" }]);
  const contract = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } };
  // Not set: the preview says so, the invoice goes without a retention once the owner confirms.
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-01",
    period: null, currency: "EUR", note: "", lines: [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }] } });
  assert.deepEqual((await call("invoices.previewIssue", { id: draft.id.slice("manual:".length) })).warnings,
    ["Удержание IRPF по договору не задано: клиент-предприниматель в Испании удерживает его с гонорара (15 %, 7 % в первые годы — ст. 95 RIRPF). "
      + "Задайте ставку в карточке договора или выпустите без удержания."]);
  await call("registry.update", { ...contract, irpfRetention: "15" });
  const invoice = await issue("2026-12-01", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  assert.deepEqual([invoice.totalMinor, invoice.retention], ["106000", { rate: "15", minor: "15000" }]);
  const printed = await call("invoices.print", { id: invoice.id });
  const { text: pages } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(printed.contentBase64, "base64"))), { mergePages: true });
  const lines = String(pages).split("\n").map(line => line.trim());
  // A Spanish client: the invoice in Spanish (small slice 2), totals one per line.
  {
    // The lines of the document, each once and in its order.
    const wanted = ["Base imponible total 1.000,00 EUR", "Cuota IVA total 210,00 EUR", "Total factura 1.210,00 EUR", "Retención IRPF 15 % -150,00 EUR",
    "Total a pagar 1.060,00 EUR"];
    assert.deepEqual(lines.filter(line => wanted.includes(line)), wanted);
  }
  await pay("r1", [{ invoiceId: invoice.id, minor: "106000" }]);
  assert.deepEqual((await call("settlements.balances")).map((row: any) => row.minor), ["0"]);
  const cash = await call("cashflow.view");
  assert.deepEqual(incomeRows(cash), [{ description: "Cobro · Cliente sintético · счёт № DEAL/2026/1", date: "2026-12-10", minor: "100000" }]);
  // Review of the K1 audit, 5: the retention is not in the estimate yet — said beside it, the estimate unchanged.
  assert.deepEqual(cash.taxTarget.notes.filter((note: string) => note.startsWith("Не учтено: удержания")),
    ["Не учтено: удержания IRPF клиентами 150,00\u00a0€ за 2026 — это уже уплаченный налог, а оценка 130 и 100 его пока не вычитает."]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.baseMinor, row.outputMinor]), [["100000", "21000"]]);
});

test("налоговый аудит 23: компенсация 100 € — suplido вне базы IVA (ст. 78.Tres.3.º LIVA), перевыставляемая затрата — с IVA; вид не задан — предупреждение", async t => {
  const { call, issue } = await spanishStand(t, []);
  const expense = { projectId: "_general", supplier: "Синтетический перевозчик", category: "other", date: "2026-11-03", minor: "10000", currency: "EUR",
    basis: "Оплачено от имени клиента по его поручению" };
  await call("expenses.create", { expense: { ...expense, id: "s-1" }, clientId: "client" });
  await call("expenses.create", { expense: { ...expense, id: "r-1" }, clientId: "client" });
  await call("expenses.create", { expense: { ...expense, id: "w-1" }, clientId: "client" });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
  const work = { description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" };
  const compensation = (expenseId: string, compensationKind?: string) => ({ description: "Billete a cargo del cliente", minor: "10000", vat: "client",
    compensation: { projectId: "_general", expenseId }, ...compensationKind ? { compensationKind } : {} });
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-01",
    period: null, currency: "EUR", note: "", lines: [work, compensation("w-1")] } });
  assert.deepEqual((await call("invoices.previewIssue", { id: draft.id.slice("manual:".length) })).warnings,
    ["Компенсация «Billete a cargo del cliente»: не указано, suplido ли это (расход от имени и по поручению клиента — вне базы IVA, ст. 78.Tres.3.º LIVA) "
      + "или перевыставляемая затрата (входит в базу IVA и в доход). Пока не указано, строка идёт как затрата."]);
  // Suplido: no IVA, out of the base of 303, of the retention and of the income; the client pays it in full.
  const suplido = await issue("2026-12-01", [work, compensation("s-1", "suplido")]);
  assert.deepEqual([suplido.baseMinor, suplido.totalMinor, suplido.retention], ["100000", "116000", { rate: "15", minor: "15000" }]);
  const printed = await call("invoices.print", { id: suplido.id });
  const { text: pages } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(printed.contentBase64, "base64"))), { mergePages: true });
  const lines = String(pages).split("\n").map(line => line.trim());
  {
    // The lines of the document, each once and in its order.
    const wanted = ["¹ Suplido: art. 78.Tres.3.º Ley 37/1992, fuera de la base imponible", "Base imponible total 1.000,00 EUR", "Cuota IVA total 210,00 EUR",
    "Suplidos 100,00 EUR", "Total factura 1.310,00 EUR", "Retención IRPF 15 % -150,00 EUR", "Total a pagar 1.160,00 EUR"];
    assert.deepEqual(lines.filter(line => wanted.includes(line)), wanted);
  }
  // A rebilled cost: its IVA by the client (Spanish — 21 %), in the base.
  const rebilled = await issue("2026-12-02", [compensation("r-1", "rebilled")]);
  assert.deepEqual([rebilled.baseMinor, rebilled.totalMinor], ["10000", "10600"]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.baseMinor, row.outputMinor]),
    [["100000", "21000"], ["10000", "2100"]]);
});

test("налоговый аудит, валюта: счёт с испанским IVA в RUB не выпускается — квота нужна и в евро (RD 1619/2012 ст. 12), курса ст. 79.Once в Ledger нет", async t => {
  const { call } = await spanishStand(t, []);
  const { id: rubAccount } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  await call("registry.add", { kind: "contract", id: "rub", clientId: "client", reference: "Договор в рублях", conversion: { kind: "none" } });
  await call("registry.setSettlement", { clientId: "client", contractId: "rub", contour: "autonomo", currency: "RUB", accountId: rubAccount });
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "rub", issuedOn: "2026-12-01",
    period: null, currency: "RUB", note: "", lines: [{ description: "Servicios", minor: "10000", vat: "client" }] } });
  await assert.rejects(call("invoices.previewIssue", { id: draft.id.slice("manual:".length) }), { code: "invalid",
    message: "Счёт с испанским IVA не в евро: квота IVA указывается и в евро по курсу ст. 79.Once LIVA (RD 1619/2012 ст. 12), а курса в Ledger нет — выпустите счёт в евро." });
});
