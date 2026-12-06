// K2a: the record books through the plugin's RPC on a synthetic autónomo stand. Review 1: the books count their own sums
// from the documents and are reconciled with 303, 349 and the year's IRPF as a second, independent count; explanations
// hold only for their exact amount; a document in another currency stands outside the books; model 100 is compared only
// for a year it counts; depreciation is recorded per closed quarter. Literals of the reviewer; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { workbookRows } from "../../src/adapters/bb/accounts/xlsx-reader.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { recordFiling, rectify } from "../settlements/filing.ts";
import { omittedSale } from "../spain-tax/omitted-sale.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Sintética 2, 46002 València" };
async function purchase(stand: Stand, id: string, date: string, vat: object = { baseMinor: "20000", rate: "21", vatMinor: "4200" }, minor = "24200") {
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other",
    date, minor, currency: "EUR", basis: "Licencia (sintética)", vat } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
}
const totals = (view: any) => view.totals.find((row: any) => row.quarter === null);
const id = (text: string) => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, "ID").replace(/acct-[0-9a-f]{8}/u, "acct");
const shortRow = (row: any) => [id(row.document), row.period.quarter, row.vat?.baseMinor ?? null, row.vat?.quotaMinor ?? null, row.vat?.deductibleMinor ?? null,
  row.irpf?.minor ?? null, row.irpf?.withheldMinor ?? null, row.reverses];
const cells = (file: { contentBase64: string }) => workbookRows(Buffer.from(file.contentBase64, "base64"))
  .map(row => Array.from(row, cell => cell === undefined ? null : "text" in cell ? cell.text : cell.number));
const clean = { ok: true, check: { ok: true, problems: [], pending: [] }, differences: [], outside: [], ambiguous: [] };

test("K2a: счёт 6 400,00 € + IVA 1 344,00 €, оплата 7 744,00 €, чек 242,00 € — книга считает сама: доход 6 400,00, расход 200,00, вычет 42,00; сверка зелёная", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await purchase(stand, "tool", "2026-12-15");
  assert.equal((await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).pending, 3);
  const before = await stand.call("books.reconcile");
  // Not posted is no difference: the books are counted from the documents; the guard says what waits for «Провести».
  assert.deepEqual([before.ok, before.differences, before.check.problems, before.check.pending.map(id)], [true, [], [], [
    "Документ income:ID|manual:ID в книге «Счета выставленные и доходы»: не проведён.",
    "Документ sale:manual:ID:0 в книге «Счета выставленные и доходы»: не проведён.",
    "Документ purchase:tool в книге «Счета полученные и расходы»: не проведён."]]);
  assert.deepEqual(await stand.call("books.post"), { added: 3 });
  assert.deepEqual(await stand.call("books.post"), { added: 0 });
  const issued = await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 });
  assert.deepEqual(issued.entries.map(shortRow), [["sale:manual:ID:0", 4, "640000", "134400", "0", null, null, null], ["income:ID|manual:ID", 4, null, null, null, "640000", null, null]]);
  assert.deepEqual(totals(issued), { quarter: null, baseMinor: "640000", vatMinor: "134400", deductibleMinor: "0", irpfMinor: "640000", withheldMinor: "0",
    amountMinor: "774400", outside: 0 });
  const received = await stand.call("books.view", { book: "received", year: 2026, quarter: null });
  assert.deepEqual(received.entries.map(shortRow), [["purchase:tool", 4, "20000", "0", "4200", "20000", null, null]]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

test("K2a, проверка 1, A: удержание 15 % — счёт 1 000,00 + 210,00 − 150,00, оплата 1 060,00: в книге удержание 150,00 при поступлении, в выгрузке 15,00 / 150,00", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "1060.00" }]);
  await stand.call("registry.update", spanish);
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "106000" }]);
  await stand.call("books.post");
  const issued = await stand.call("books.view", { book: "issued", year: 2026, quarter: null });
  assert.deepEqual(issued.entries.map(shortRow), [["sale:manual:ID:0", 4, "100000", "21000", "0", null, null, null], ["income:ID|manual:ID", 4, null, null, null, "100000", "15000", null]]);
  assert.equal(totals(issued).withheldMinor, "15000");
  const file = await stand.call("books.export", { year: 2026, book: "issued" });
  assert.equal(file.name, "2026X1234567LUСинтетический предприниматель.xlsx");
  const rows = cells(file);
  assert.deepEqual([rows[0][9], rows[2][8], rows[4][8]], ["LIBRO REGISTRO FACTURAS EXPEDIDAS Y LIBRO REGISTRO DE VENTAS E INGRESOS (Nombre del fichero: 2026X1234567LUСинтетический предприниматель)",
    "NIF: X1234567L", "NOMBRE O RAZÓN SOCIAL: Синтетический предприниматель"]);
  assert.deepEqual([rows[5][0], rows[7][0], rows[8][7], rows[9][6]], ["Autoliquidación(11)", "Ejercicio", "Decimal(12,2)", "IRPF"]);
  // The invoice line, then its collection repeating the invoice's data with the base it carries and the retention (nota 26).
  const pick = (row: (string | null)[]) => ({ A: row[0], B: row[1], F: row[5], G: row[6], H: row[7], I: row[8], L: row[11], P: row[15], Q: row[16], R: row[17], S: row[18],
    U: row[20], V: row[21], W: row[22], X: row[23], AA: row[26], AB: row[27], AC: row[28], AE: row[30], AF: row[31] });
  assert.deepEqual(rows.slice(10).map(pick), [
    { A: "2026", B: "4T", F: "F1", G: null, H: null, I: "01/12/2026", L: "DEAL/2026/1", P: "B99999999", Q: "Cliente sintético", R: "01", S: "S1", U: "1210,00", V: "1000,00",
      W: "21,00", X: "210,00", AA: null, AB: null, AC: null, AE: null, AF: null },
    { A: "2026", B: "4T", F: "F1", G: "I01", H: "1000,00", I: "01/12/2026", L: "DEAL/2026/1", P: "B99999999", Q: "Cliente sintético", R: "01", S: null, U: null, V: null,
      W: null, X: null, AA: "10/12/2026", AB: "1060,00", AC: "01", AE: "15,00", AF: "150,00" },
  ]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

// DEFECT OF THE CALCULATION (review 1, C; review 2, 6a; fixed by another slice): the calculation takes the client's advance
// for income. When it is fixed in main, the calculation counts 6 354,68 and this literal changes to a green reconciliation.
test("K2a, проверка 1, C: оплата 7 744,00 с переплатой после исправления −45,32 — книга: доход 6 354,68 (переплата 54,84 — деньги клиента), расчёт 6 409,52: расхождение без объяснения", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await rectify(stand, invoice.id, "2026-12-21", "-4532");
  await stand.call("books.post");
  assert.equal(totals(await stand.call("books.view", { book: "issued", year: 2026, quarter: null })).irpfMinor, "635468");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences], [false, [
    { area: "IRPF", period: "2026", document: null, title: "доход (сбор года модели 130)", book: "6 354,68 €", calc: "6 409,52 €", explained: null },
    { area: "IRPF", period: "2026", document: null, title: "доход (модель 100)", book: "6 354,68 €", calc: "6 409,52 €", explained: null },
  ]]);
});

test("K2a, проверка 1, 2: расход 5 000,00 RUB без курса — «вне книги» в рублях со своим знаком, расхождения нет", async t => {
  const stand = await settlementStand(t, []);
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "rub1", supplier: "СИНТЕТИКА ООО", category: "other", date: "2026-11-21",
    minor: "500000", currency: "RUB", basis: "Сервис (синтетика)" } });
  await stand.call("books.post");
  assert.deepEqual(await stand.call("books.reconcile"), { ...clean, outside: [{ document: "purchase:rub1", title: "СИНТЕТИКА ООО", period: { year: 2026, quarter: 4 },
    currency: "RUB", minor: "500000" }] });
  const [entry] = (await stand.call("books.view", { book: "received", year: 2026, quarter: 4 })).entries;
  assert.deepEqual([entry.currency, entry.outside, entry.foreign, entry.vat, entry.irpf], ["RUB", "no_rate", { currency: "RUB", minor: "500000" }, null, null]);
});

test("K2a, проверка 1, 3 и 6: монитор 1 200,00 € с 01.10.2026 — квота закрытого квартала одной записью, текущий квартал — оценка; в январе модель 100 нового года не сравнивается", async t => {
  const stand = await settlementStand(t, [], "2026-10-01T10:00:00Z");
  await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-10-01", isNew: true, source: null, costMinor: "120000" });
  const added: number[] = [];
  for (const day of ["2026-10-01", "2026-10-02", "2026-11-15", "2026-12-31"]) {
    await stand.travel(day);
    added.push((await stand.call("books.post")).added);
  }
  assert.deepEqual(added, [0, 0, 0, 0]);
  // IV is running: 26 % of 1 200,00 for 92 of 365 days = 78,64 — an estimate, not an entry; the guard stays green.
  const running = await stand.call("books.view", { book: "assets", year: 2026, quarter: null });
  assert.deepEqual([running.entries, running.estimates.map((row: any) => [row.title, row.period, row.minor]), running.pending],
    [[], [["Монитор (синтетика)", { year: 2026, quarter: 4 }, "7864"]], 0]);
  assert.deepEqual((await stand.call("books.reconcile")).ok, true);
  await stand.travel("2027-01-28");
  assert.deepEqual(await stand.call("books.post"), { added: 1 });
  const [entry] = (await stand.call("books.view", { book: "assets", year: 2026, quarter: 4 })).entries;
  assert.deepEqual([id(entry.document), entry.irpf.minor], ["asset:ID:2026Q4", "7864"]);
  assert.deepEqual(await stand.call("books.post"), { added: 0 });
  // 28.01.2027: model 100 still counts 2026 — 2027 (I's estimate 19,66) is compared with the year's collection only.
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

test("K2a, проверка 1, D: rectificativa IV записана (250,00 / 52,50), затем сумма продажи стала 999,00 — объяснение не принимается", async t => {
  const { call, db } = await omittedSale(t, "ES");
  const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: preview.quotaMinor, confirmation: preview.token });
  const before = await call("books.reconcile");
  assert.deepEqual([before.ok, before.differences.map((row: any) => [row.document, row.book, row.calc, row.explained])], [true, [
    ["sale:arch:2026:2", "база 250,00 €, IVA 52,50 €", "нет", "rectificativa подана — документ в её составе, квота совпадает с записанной"]]]);
  db.prepare("UPDATE imported_invoices SET minor = '99900' WHERE number = 2").run();
  const after = await call("books.reconcile");
  assert.equal(after.ok, false);
  assert.deepEqual(after.differences.filter((row: any) => row.area === "303").map((row: any) => [row.document, row.book, row.calc, row.explained]),
    [["sale:arch:2026:2", "база 999,00 €, IVA 209,79 €", "нет", null]]);
});

test("K2a, проверка 1, 8: повреждённая строка книги — страж её называет, «Провести» не падает и берёт номер после неё", async t => {
  const stand = await settlementStand(t, []);
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.call("books.post");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  db.prepare("INSERT INTO ledger_books_entries (seq, book, document, body, at) VALUES (2, 'issued', 'x', '{\"seq\":2}', 'now')").run();
  assert.deepEqual((await stand.call("books.check")).problems, ["Запись № 2 повреждена: не читается как запись книги — восстановите книгу из копии."]);
  await stand.issue("2026-12-06", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  assert.deepEqual(await stand.call("books.post"), { added: 1 });
  assert.deepEqual((db.prepare("SELECT max(seq) AS n FROM ledger_books_entries").get() as { n: number }).n, 3);
});

test("K2a, проверка 1, 9: покупка 200,00/42,00 поданного IV исправлена на 300,00/63,00 — запись по разнице в IV, поданная стоит; сверка объясняет «после подачи»", async t => {
  const stand = await settlementStand(t, [], "2026-11-02T10:00:00Z");
  await purchase(stand, "p1", "2026-11-11");
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.call("books.post");
  await stand.travel("2027-02-03");
  await stand.call("expenses.update", { projectId: "_general", expenseId: "p1", clientId: null, expense: { projectId: "_general", id: "p1", supplier: "SYNTHTOOLS SL",
    category: "other", date: "2026-11-11", minor: "36300", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "30000", rate: "21", vatMinor: "6300" } } });
  assert.deepEqual(await stand.call("books.post"), { added: 1 });
  const entries = (await stand.call("books.view", { book: "received", year: 2026, quarter: 4 })).entries;
  assert.deepEqual(entries.map((row: any) => [row.seq, row.vat.baseMinor, row.vat.deductibleMinor, row.difference ?? null]), [[1, "20000", "4200", null], [2, "10000", "2100", true]]);
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences.map((row: any) => [row.period, row.document, row.book, row.calc, row.explained])], [true, [
    ["IV квартал 2026", "purchase:p1", "база 300,00 €, IVA 0,00 €, к вычету 63,00 €", "база 200,00 €, IVA 0,00 €, к вычету 42,00 €",
      "изменилось после подачи — поданная форма держит прежние цифры, изменение показано в «После подачи»"]]]);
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
  assert.deepEqual([correction.number, correction.period, correction.vat.baseMinor, correction.vat.held303, correction.vat.form349.period],
    ["DEAL/2027/R/1", { year: 2026, quarter: 4 }, "-300", true, { year: 2026, quarter: 4 }]);
  assert.equal(totals(fourth).baseMinor, "152894");
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

test("K2a: счёт MacTower за ноябрь 250,00 € импортирован после подачи 303 IV — книга в IV (rectificativa), расчёт IV — поданные цифры: объяснено по сумме", async t => {
  const { call } = await omittedSale(t, "ES");
  await call("books.post");
  const late = (await call("books.view", { book: "issued", year: 2026, quarter: 4 })).entries.find((row: any) => row.document === "sale:arch:2026:2");
  assert.deepEqual([late.period, late.vat.baseMinor, late.vat.quotaMinor, late.vat.amends], [{ year: 2026, quarter: 4 }, "25000", "5250", { year: 2026, quarter: 4 }]);
  assert.deepEqual(await call("books.reconcile"), { ...clean, differences: [{ area: "303", period: "IV квартал 2026", document: "sale:arch:2026:2", title: "Cliente Síntesis",
    book: "база 250,00 €, IVA 52,50 €", calc: "нет", explained: "не вошло в поданную 303 — autoliquidación rectificativa за этот период" }] });
});

test("K2a: услуга клиенту ЕС 1 000,00 € — 349 (S, DE, DE999999999, IV 2026); выгрузка: N2, NIF-IVA с типом 02", async t => {
  const stand = await settlementStand(t, []);
  await stand.issue("2026-11-10", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  await stand.call("books.post");
  const [entry] = (await stand.call("books.view", { book: "issued", year: 2026, quarter: 4 })).entries;
  assert.deepEqual([entry.vat.treatment, entry.vat.baseMinor, entry.vat.quotaMinor, entry.vat.form349],
    ["eu_b2b", "100000", "0", { key: "S", country: "DE", vatNumber: "DE999999999", period: { year: 2026, quarter: 4 }, rectifies: null, complementary: null }]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
  const rows = cells(await stand.call("books.export", { year: 2026, book: "issued" }));
  assert.deepEqual([rows[10][13], rows[10][15], rows[10][18], rows[10][20], rows[10][22]], ["02", "DE999999999", "N2", "1000,00", null]);
});

// DEFECT OF THE CALCULATION (review 1; fixed by another slice): without IVA the calculation takes the cash (850,00) for
// income. When it is fixed in main, it counts 1 000,00 and this literal changes to a green reconciliation.
test("K2a, проверка 1, найдено: счёт без IVA (клиент ЕС) с удержанием 15 % — 1 000,00 − 150,00, оплата 850,00: книга — доход 1 000,00, расчёт — 850,00 (дефект расчёта, не исправлен)", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "850.00" }]);
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Honorarios", minor: "100000", vat: "eu_b2b" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "85000" }]);
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences], [false, [
    { area: "IRPF", period: "2026", document: null, title: "доход (сбор года модели 130)", book: "1 000,00 €", calc: "850,00 €", explained: null },
    { area: "IRPF", period: "2026", document: null, title: "доход (модель 100)", book: "1 000,00 €", calc: "850,00 €", explained: null },
  ]]);
});

test("K2a, проверка 1, 11: суплидо 100,00 € в счёте 1 000,00 + IVA 210,00 − удержание 150,00 — книга провизий и суплидо (ст. 6.3 HAC/773/2019); доход по оплате 1 160,00 — база 1 000,00", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "1160.00" }]);
  await stand.call("registry.update", spanish);
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
  await stand.call("expenses.create", { clientId: "client", expense: { projectId: "_general", id: "s-1", supplier: "Синтетический перевозчик", category: "other",
    date: "2026-11-03", minor: "10000", currency: "EUR", basis: "Оплачено от имени клиента по его поручению" } });
  const invoice = await stand.issue("2026-12-01", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" },
    { description: "Billete a cargo del cliente", minor: "10000", vat: "client", compensation: { projectId: "_general", expenseId: "s-1" }, compensationKind: "suplido" }] as never);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "116000" }]);
  await stand.call("books.post");
  const provisions = await stand.call("books.view", { book: "provisions", year: 2026, quarter: null });
  assert.deepEqual(provisions.entries.map((row: any) => [id(row.document), row.number, row.title, row.amountMinor, row.counterparty]),
    [["suplido:manual:ID:1", "DEAL/2026/1", "Billete a cargo del cliente", "10000", { name: "Cliente sintético", taxId: "B99999999" }]]);
  assert.equal(totals(provisions).amountMinor, "10000");
  const income = (await stand.call("books.view", { book: "issued", year: 2026, quarter: null })).entries.find((row: any) => row.document.startsWith("income:"));
  assert.deepEqual([income.irpf.minor, income.irpf.withheldMinor, income.amountMinor], ["100000", "15000", "116000"]);
  const file = await stand.call("books.export", { year: 2026, book: "provisions" });
  const rows = cells(file);
  assert.deepEqual(rows[5], ["Número de anotación", "Naturaleza", "Fecha", "Importe", "Cliente (por cuenta de quien)", "NIF Cliente", "Perceptor del suplido", "Número de factura",
    "Concepto", "Referencia Externa"]);
  assert.deepEqual(rows[6].slice(1, 8), ["Suplido", "01/12/2026", "100,00", "Cliente sintético", "B99999999", null, "DEAL/2026/1"]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

test("K2a, проверка 1: поступление датировано 10.12.2026, сегодня 06.12.2026 — в IRPF года по сегодня его нет ни в книге, ни в расчёте; сверка зелёная", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }], "2026-12-06T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await stand.call("books.post");
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

// DEFECT OF THE CALCULATION (review 1; fixed by another slice): the calculation counts the fee's share as missing income
// and not as a cost. When it is fixed in main, it counts 6 400,00 and a cost of 10,00 and this literal changes to green.
test("K2a, проверка 1, найдено: оплата 7 734,00 + комиссия банка 10,00 по счёту 6 400,00 + 1 344,00 — книга: доход 6 400,00, расход-комиссия 10,00; расчёт: доход 6 391,74 без расхода (дефект расчёта, не исправлен)", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7734.00" }]);
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }], "1000");
  await stand.call("books.post");
  const fee = (await stand.call("books.view", { book: "received", year: 2026, quarter: null })).entries.find((row: any) => row.document.startsWith("fee:"));
  assert.deepEqual([fee.title, fee.irpf.minor, fee.vat], ["Комиссия банка: DEAL/2026/1", "1000", null]);
  const result = await stand.call("books.reconcile");
  assert.deepEqual(result.differences.map((row: any) => [row.title, row.book, row.calc, row.explained]), [
    ["доход (сбор года модели 130)", "6 400,00 €", "6 391,74 €", null], ["расходы и амортизация (сбор года модели 130)", "10,00 €", "0,00 €", null],
    ["доход (модель 100)", "6 400,00 €", "6 391,74 €", null], ["расходы и амортизация (модель 100)", "10,00 €", "0,00 €", null]]);
});

test("проверка 2 K2a, 2: покупка 940,60 + 197,53 при доле 86 % — запись: база 808,92, к вычету 169,88, расход 808,92; сверка зелёная", async t => {
  const stand = await settlementStand(t, []);
  await purchase(stand, "p1", "2026-11-20", { baseMinor: "94060", rate: "21", vatMinor: "19753", businessPercent: 86 }, "113813");
  await stand.call("books.post");
  const [entry] = (await stand.call("books.view", { book: "received", year: 2026, quarter: null })).entries;
  assert.deepEqual([entry.vat.baseMinor, entry.vat.deductibleMinor, entry.irpf.minor], ["80892", "16988", "80892"]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});

// DEFECT OF THE CALCULATION (review 2 of K2a, 3; fixed by another slice): when it is fixed in main, the calculation's figure
// here becomes 250,00 and this test turns into a green reconciliation.
test("проверка 2 K2a, 3, найдено: услуга из Ирландии 500,00 € при доле 50 % — книга: расход 250,00; расчёт: 500,00 (дефект расчёта, не исправлен)", async t => {
  const stand = await settlementStand(t, []);
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "eu1", supplier: "SYNTHCLOUD LTD", category: "other", date: "2026-11-20",
    minor: "50000", currency: "EUR", basis: "Cloud (sintética)", vat: { baseMinor: "50000", rate: "0", vatMinor: "0", businessPercent: 50 } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "eu1", regime: "eu_reverse", supplierName: "Synthcloud Ltd", country: "IE",
    vatNumber: "IE9999999W", reference: "SC-1" });
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences.map((row: any) => [row.area, row.title, row.book, row.calc, row.explained])], [false, [
    ["IRPF", "расходы и амортизация (сбор года модели 130)", "250,00 €", "500,00 €", null], ["IRPF", "расходы и амортизация (модель 100)", "250,00 €", "500,00 €", null]]]);
});

const accrual = async (stand: Stand) => {
  const { defaultSettings } = await import("../../src/core/irpf/settings.ts");
  for (const year of [2026, 2027]) await stand.call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: "accrual" });
};

test("проверка 2 K2a, 4: начисление — счёт 05.12.2026 на 1 000,00, исправление 10.02.2027 на −100,00: книга относит его к 2027, расчёт — к 2026; «неоднозначно по норме», экран не красный", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await accrual(stand);
  await stand.call("registry.update", spanish);
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-02-10");
  await rectify(stand, invoice.id, "2027-02-10", "-10000");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences, result.ambiguous.map((row: any) => [id(row.document), row.number, row.bookYear, row.calcYear, row.minor])], [true, [], [
    ["sale:manual:ID:0:rect:ID:0", "DEAL/2027/R/1", 2027, 2026, "-10000"]]]);
  assert.equal(result.ambiguous[0].text, "Исправление счёта: книга — в году исправления (2027), расчёт — в году счёта (2026). Ошибка относится к году операции, скидка, данная позже, — к году, когда дана (ст. 80.Dos LIVA; NRV 14ª PGC): вопрос бухгалтеру.");
});

test("проверка 2 K2a, 4: начисление — счёт MacTower за 12.2026 на 980,24 импортирован после подачи 303 IV: книга — 2026 (год операции), расчёт — и в 2027 (период IVA); на 05.04.2027 — «неоднозначно по норме»", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-12", amount: "1210.00" }], "2026-12-05T10:00:00Z");
  await accrual(stand);
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-12-14");
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-01-28");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 1, '2026-12', 'EUR', '98024', x'00', 'h', x'00', 'p')").run();
  await stand.call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" });
  // Seen on 05.04.2027 (the reviewer's b7): the calculation counts it in 2026 (model 100) and again in 2027 (the target of 130).
  await stand.travel("2027-04-05");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences.filter((row: any) => row.area === "IRPF"), result.ambiguous.map((row: any) => [row.document, row.bookYear, row.calcYear, row.minor])],
    [true, [], [["sale:arch:2026:1", 2026, 2027, "98024"]]]);
  // DEFECT OF THE CALCULATION (review 2, finding 4; not fixed here): it counts the December invoice in 2026 and again in
  // 2027. When it is fixed in main, the calculation counts it once in 2026 and this ambiguity goes.
  assert.equal(result.ambiguous[0].text, "Счёт подан поздно: книга — в году операции (2026), расчёт считает его дважды — в 2026 и ещё раз в 2027 (дефект расчёта по начислению, исправляется отдельно). По ст. 14.1.a LIRPF доход — по дате операции; вопрос бухгалтеру.");
});

test("проверка 2 K2a, 3–4, найдено широким свойством: начисление, 303 IV в архиве без записи подачи; исправление −3,00 € счёта ЕС 28.01 — 303 его держит, расчёт по 349 IV относит к 2026, книга — к 2027: «неоднозначно по норме»", async t => {
  const stand = await settlementStand(t, [], "2026-11-11T10:00:00Z");
  await accrual(stand);
  const invoice = await stand.issue("2026-11-11", [{ description: "Работы", minor: "152894", vat: "eu_b2b" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-300");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences, result.ambiguous.map((row: any) => [id(row.document), row.number, row.bookYear, row.calcYear, row.minor])], [true, [], [
    ["sale:manual:ID:0:rect:ID:0", "DEAL/2027/R/1", 2027, 2026, "-300"]]]);
});

// DEFECT OF THE CALCULATION (found by the wide property, not fixed here): by devengo the calculation reads each row of 303
// and of 349 as a sale, so a correction 303 puts in I 2027 and 349 in IV 2026 is income in both years. When it is fixed in
// main, this literal changes: the calculation counts it once, the ambiguity's text loses «дважды» (or the line goes).
test("проверка 2 K2a, 3–4, найдено широким свойством: начисление, 303 IV подана, 349 нет; исправление −3,00 € счёта ЕС 28.01 — расчёт считает его и в 2026 (349 IV), и в 2027 (303 I): «неоднозначно», с названным дефектом расчёта (не исправлен)", async t => {
  const stand = await settlementStand(t, [], "2026-11-11T10:00:00Z");
  await accrual(stand);
  const invoice = await stand.issue("2026-11-11", [{ description: "Работы", minor: "152894", vat: "eu_b2b" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-300");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.differences.filter((row: any) => row.explained === null), result.ambiguous.map((row: any) => [id(row.document), row.bookYear, row.calcYear, row.minor, row.text])], [true, [], [
    ["sale:manual:ID:0:rect:ID:0", 2027, 2026, "-300", "Исправление счёта: книга — в году исправления (2027), расчёт считает его дважды — в 2027 и ещё раз в 2026 (дефект расчёта по начислению, исправляется отдельно). Ошибка относится к году операции, скидка, данная позже, — к году, когда дана (ст. 80.Dos LIVA; NRV 14ª PGC): вопрос бухгалтеру."]]]);
});

// DEFECT OF THE CALCULATION (found by the wide property, not fixed here): by devengo the calculation reads the sales placed
// for IVA, and a document a provisional 303 holds (no 349 row: not EU) is in none of them — its income is lost until the
// filing is recorded. When it is fixed in main, this literal changes to a green reconciliation.
test("проверка 2 K2a, 3–4, найдено широким свойством: начисление, 303 IV в архиве без записи подачи; исправление −3,00 € испанского счёта 28.01 — книга: доход 2027 −3,00; расчёт его теряет (0,00): красное (дефект расчёта, не исправлен)", async t => {
  const stand = await settlementStand(t, [], "2026-11-11T10:00:00Z");
  await accrual(stand);
  await stand.call("registry.update", spanish);
  const invoice = await stand.issue("2026-11-11", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "303-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "303", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-300");
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.ambiguous, result.differences.filter((row: any) => row.explained === null).map((row: any) => [row.period, row.title, row.book, row.calc])], [false, [], [
    ["2027", "доход (сбор года модели 130)", "−3,00 €", "0,00 €"]]]);
});

test("проверка 2 K2a, 4: по кассе тот же поздний счёт MacTower — «Сходятся», неоднозначного нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-01-28");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 1, '2026-12', 'EUR', '98024', x'00', 'h', x'00', 'p')").run();
  await stand.call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" });
  const result = await stand.call("books.reconcile");
  assert.deepEqual([result.ok, result.ambiguous], [true, []]);
});

test("проверка 2 K2a, 5 (мутации C7, B7): 303 IV подана, исправление 10.05.2027 (I не подан) — и книга, и расчёт во II квартале 2027, сверка зелёная; перенос в период счёта — красная", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-05-10");
  await rectify(stand, invoice.id, "2027-05-10", "-10000");
  await stand.call("books.post");
  const second = (await stand.call("books.view", { book: "issued", year: 2027, quarter: 2 })).entries;
  assert.deepEqual(second.map((row: any) => [row.number, row.period, row.vat.baseMinor]), [["DEAL/2027/R/1", { year: 2027, quarter: 2 }, "-10000"]]);
  const rows = (await stand.call("spainTax.quarter", { year: 2027, quarter: 2 })).rows.filter((row: any) => row.kind === "sale").map((row: any) => row.baseMinor);
  assert.deepEqual(rows, ["-10000"]);
  assert.deepEqual(await stand.call("books.reconcile"), clean);
});
