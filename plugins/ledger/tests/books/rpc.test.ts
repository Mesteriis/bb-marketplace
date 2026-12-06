// K2a: the record books through the plugin's RPC on a synthetic autónomo stand — posting (deterministic, idempotent),
// the guard, the reconciliation with 303, 349 and the IRPF of the year, the AEAT-format workbook. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { workbookRows } from "../../src/adapters/bb/accounts/xlsx-reader.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling, rectify } from "../settlements/filing.ts";
import { omittedSale } from "../spain-tax/omitted-sale.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function purchase(stand: Stand, id: string, date: string) {
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other",
    date, minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
}
const totals = (view: any) => view.totals.find((row: any) => row.quarter === null);
const shortRow = (row: any) => [row.document.replace(/manual:[0-9a-f-]{36}/u, "manual:ID").replace(/acct-[0-9a-f]{8}/u, "acct"), row.period.quarter,
  row.vat?.baseMinor ?? null, row.vat?.quotaMinor ?? null, row.vat?.deductibleMinor ?? null, row.irpf?.minor ?? null, row.reverses];

test("K2a: счёт 6 400,00 € (IVA 21 %), оплата 7 744,00 €, чек 242,00 € — «Провести» добавляет 4 записи, повтор ничего, страж и сверка зелёные", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await purchase(stand, "tool", "2026-12-15");
  assert.equal((await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).pending, 4);
  assert.deepEqual(await stand.call("books.post"), { added: 4 });
  assert.deepEqual(await stand.call("books.post"), { added: 0 });
  const issued = await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 });
  assert.deepEqual(issued.entries.map(shortRow), [["income:acct:r1", 4, null, null, null, "640000", null], ["sale:manual:ID:0", 4, "640000", "134400", "0", null, null]]);
  assert.deepEqual(totals(issued), { quarter: null, baseMinor: "640000", vatMinor: "134400", deductibleMinor: "0", irpfMinor: "640000", outside: 0 });
  assert.equal(issued.entries[1].number, "DEAL/2026/1");
  assert.equal(issued.entries[1].vat.rate, "21");
  const received = await stand.call("books.view", { book: "received", year: 2026, quarter: null });
  assert.deepEqual(received.entries.map(shortRow), [["expense:expense:tool", 4, null, null, null, "20000", null], ["purchase:tool", 4, "20000", "0", "4200", null, null]]);
  assert.deepEqual([issued.pending, issued.years], [0, [2026]]);
  assert.deepEqual(await stand.call("books.check"), { ok: true, problems: [] });
  assert.deepEqual(await stand.call("books.reconcile"), { ok: true, check: { ok: true, problems: [] }, differences: [] });
});

test("K2a: исправление −45,32 € после проведения — сверка называет документ и обе суммы, «Провести» добавляет одну запись", async t => {
  const stand = await settlementStand(t, []);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.call("books.post");
  await rectify(stand, invoice.id, "2026-12-21", "-4532");
  const before = await stand.call("books.reconcile");
  const document = before.differences[0]?.document as string;
  assert.match(document, /^sale:manual:[0-9a-f-]{36}:0:rect:[0-9a-f-]{36}:0$/u);
  assert.deepEqual(before, { ok: false, check: { ok: false, problems: [`Документ ${document} в книге «Счета выставленные и доходы»: не проведён.`] },
    differences: [{ area: "303", period: "IV квартал 2026", document, title: "Синтетический клиент", book: "нет", calc: "база −45,32 €, IVA −9,52 €", explained: null }] });
  assert.deepEqual(await stand.call("books.post"), { added: 1 });
  assert.equal((await stand.call("books.reconcile")).ok, true);
  // Recorded apart under its own number (RIVA art. 63.6), not the corrected invoice's.
  const correction = (await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).entries.find((row: any) => row.document === document);
  assert.equal(correction.number, "DEAL/2026/R/1");
  assert.deepEqual(totals(await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })),
    { quarter: null, baseMinor: "635468", vatMinor: "133448", deductibleMinor: "0", irpfMinor: "0", outside: 0 });
});

test("K2a: услуга клиенту ЕС 1 000,00 € — запись с 349 (S, DE, DE999999999, IV 2026), сверка 303 и 349 зелёная", async t => {
  const stand = await settlementStand(t, []);
  await stand.issue("2026-11-10", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  await stand.call("books.post");
  const [entry] = (await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).entries;
  assert.deepEqual([entry.vat.treatment, entry.vat.baseMinor, entry.vat.quotaMinor, entry.vat.form349],
    ["eu_b2b", "100000", "0", { key: "S", country: "DE", vatNumber: "DE999999999", period: { year: 2026, quarter: 4 }, rectifies: null, complementary: null }]);
  assert.deepEqual((await stand.call("books.reconcile")).differences, []);
});

test("K2a: 303 IV подана 20.01.2027, исправление 28.01 — в книге в I квартале 2027, как в расчёте; поданный IV не меняется", async t => {
  const stand = await settlementStand(t, []);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.call("books.post");
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-4532");
  assert.deepEqual(await stand.call("books.post"), { added: 1 });
  const first = await stand.call("books.view", { book: "issued", year: 2027, quarter: 1 });
  assert.deepEqual(first.entries.map(shortRow), [["sale:manual:ID:0:rect:" + first.entries[0].document.split(":rect:")[1], 1, "-4532", "-952", "0", null, null]]);
  assert.deepEqual(totals(await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).baseMinor, "640000");
  assert.deepEqual(await stand.call("books.reconcile"), { ok: true, check: { ok: true, problems: [] }, differences: [] });
});

test("K2a: запись, добавленная в таблицу мимо проведения, — страж и сверка называют документ; дефект книги, не расчёта", async t => {
  const stand = await settlementStand(t, []);
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.call("books.post");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const row = db.prepare("SELECT body FROM ledger_books_entries WHERE seq = 1").get() as { body: string };
  const copy = { ...JSON.parse(row.body), seq: 2 };
  db.prepare("INSERT INTO ledger_books_entries (seq, book, document, body, at) VALUES (2, ?, ?, ?, ?)").run(copy.book, copy.document, JSON.stringify(copy), "2026-12-21T10:00:00.000Z");
  const result = await stand.call("books.reconcile");
  assert.deepEqual(result.check.problems, [`Документ ${copy.document} в книге «Счета выставленные и доходы»: две действующие записи.`,
    `Документ ${copy.document} в книге «Счета выставленные и доходы»: записано база 12 800,00 €, IVA 2 688,00 €, IRPF 0,00 €, в источнике база 6 400,00 €, IVA 1 344,00 €, IRPF 0,00 €.`]);
  assert.deepEqual(result.differences, [{ area: "303", period: "IV квартал 2026", document: copy.document, title: "Синтетический клиент",
    book: "база 12 800,00 €, IVA 2 688,00 €", calc: "база 6 400,00 €, IVA 1 344,00 €", explained: null }]);
  assert.equal(result.ok, false);
});

test("K2a: выгрузка года — XLSX формата AEAT, лист EXPEDIDAS_INGRESOS: период 4T, номер DEAL/2026/1, база 6400, ставка 21, квота 1344", async t => {
  const stand = await settlementStand(t, []);
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.call("books.post");
  const file = await stand.call("books.export", { year: 2026 });
  assert.equal(file.name, "2026 libros registro.xlsx");
  const rows = workbookRows(Buffer.from(file.contentBase64, "base64")).map(row => Array.from(row, cell => cell === undefined ? null : "text" in cell ? cell.text : cell.number));
  assert.equal(rows[0][9], "LIBRO REGISTRO FACTURAS EXPEDIDAS Y LIBRO REGISTRO DE VENTAS E INGRESOS");
  assert.equal(rows[5][21], "Base Imponible");
  const data = rows[7];
  assert.deepEqual([data[0], data[1], data[8], data[11], data[16], data[21], data[22], data[23]],
    ["2026", "4T", "05/12/2026", "DEAL/2026/1", "Синтетический клиент", "6400", "21", "1344"]);
});

test("K2a: 303 IV в архиве без записи подачи, 349 не подана; исправление −3,00 € счёта ЕС 28.01 — в 303 удержано, в 349 IV учтено: книга держит его в IV с отметкой", async t => {
  const stand = await settlementStand(t, [], "2026-11-11T10:00:00Z");
  const invoice = await stand.issue("2026-11-11", [{ description: "Работы", minor: "152894", vat: "eu_b2b" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-300");
  await stand.call("books.post");
  const fourth = await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 });
  const correction = fourth.entries.find((row: any) => row.document.includes(":rect:"));
  assert.deepEqual([correction.period, correction.vat.baseMinor, correction.vat.held303, correction.vat.form349.period], [{ year: 2026, quarter: 4 }, "-300", true, { year: 2026, quarter: 4 }]);
  assert.equal(fourth.totals.at(-1).baseMinor, "152894");
  assert.deepEqual(await stand.call("books.reconcile"), { ok: true, check: { ok: true, problems: [] }, differences: [] });
});

test("K2a: счёт MacTower за ноябрь 250,00 € импортирован после подачи 303 IV — книга держит его в IV (rectificativa), расчёт IV — поданные цифры: расхождение объяснено", async t => {
  const { call } = await omittedSale(t, "ES");
  await call("books.post");
  const fourth = await call("books.view", { book: "issued", year: 2026, quarter: 4 });
  const late = fourth.entries.find((row: any) => row.document === "sale:arch:2026:2");
  assert.deepEqual([late.period, late.vat.baseMinor, late.vat.quotaMinor, late.vat.amends, late.operationOn], [{ year: 2026, quarter: 4 }, "25000", "5250", { year: 2026, quarter: 4 }, "2026-11-30"]);
  assert.deepEqual(await call("books.reconcile"), { ok: true, check: { ok: true, problems: [] }, differences: [{ area: "303", period: "IV квартал 2026",
    document: "sale:arch:2026:2", title: "Cliente Síntesis", book: "база 250,00 €, IVA 52,50 €", calc: "нет",
    explained: "не вошло в поданную 303 — autoliquidación rectificativa за этот период" }] });
});
