// Printed forms (K1c): the invoice with the requisites of art. 6 RD 1619/2012, the rectifying invoice naming the one it
// corrects and why (art. 15), the documents at an invoice; made at issue, kept with the checksum, the same file again.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";

/** The text of the PDF as a reader gets it (pdf.js through the ToUnicode map), line by line. */
async function text(file: { contentBase64: string }) {
  const { text: pages } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true });
  return String(pages).split("\n").map(line => line.trim());
}
const shown = (lines: readonly string[], line: string) => lines.includes(line);

test("печать: счёт DEAL/2026/1 с реквизитами, исправительный DEAL/2026/R/1 со ссылкой и причиной, акт и квитанция; повтор — тот же файл", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  await call("registry.update", { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Falsa 1, Valencia" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría diciembre", minor: "785600", vat: "eu_b2b" },
    { description: "Soporte local", minor: "10000", vat: "domestic" }]);
  const first = await call("invoices.print", { id: invoice.id });
  const pdf = await text(first);
  assert.ok(Buffer.from(first.contentBase64, "base64").toString("latin1").startsWith("%PDF-1.4"));
  for (const line of ["FACTURA", "Número: DEAL/2026/1", "Fecha de expedición: 01/12/2026", "Emisor: Synthetic Autónomo", "NIF/VAT: X1234567L",
    "Domicilio: Calle Falsa 1, Valencia", "Destinatario: Синтетический клиент", "NIF/VAT: DE999999999 (DE)",
    "Base imponible: 7856,00 EUR", "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE", "IVA 21 %: 21,00 EUR",
    "Base imponible total: 7956,00 EUR", "Cuota de IVA: 21,00 EUR", "Total factura: 7977,00 EUR"]) {
    assert.ok(shown(pdf, line), line);
  }
  assert.equal(first.name, "DEAL-2026-1.pdf");
  assert.deepEqual(await call("invoices.print", { id: invoice.id }), first);

  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Descuento acordado", lines: [{ index: 0, minor: "-100000" }] };
  const corrected = await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  const rectifying = await text(await call("invoices.print", { id: corrected.rectifications[0].id }));
  for (const line of ["FACTURA RECTIFICATIVA", "Número: DEAL/2026/R/1", "Rectifica la factura: DEAL/2026/1 de 01/12/2026", "Motivo: Descuento acordado",
    "Importe de la rectificación: -1000,00 EUR"]) assert.ok(shown(rectifying, line), line);

  const act = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" });
  const made = await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: invoice.id, kind: "act", on: "2026-12-21", confirmation: act.token });
  const actText = await text(await call("invoices.print", { id: made.id }));
  assert.ok(shown(actText, "Número: DEAL/2026/1/1"));
  // Tax audit, documents: the act is the issuer's; it does not pass for the client's acceptance unless signed.
  assert.ok(!actText.some(line => line.includes("de conformidad")), "акт не утверждает согласие клиента");
  for (const line of ["Documento emitido por el prestador.", "No acredita la conformidad del cliente salvo su firma.",
    "Conforme, el cliente (firma y fecha):"]) assert.ok(shown(actText, line), line);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const receipt = (await call("invoices.documents", { invoiceId: invoice.id })).find((row: any) => row.kind === "receipt");
  const printed = await text(await call("invoices.print", { id: receipt.id }));
  for (const line of ["RECIBO DE PAGO", "Número: DEAL/2026/1/2", "Importe recibido: 100,00 EUR", "Pendiente tras el pago: 7877,00 EUR" /* the rest on the payment's date 10.12, before the rectification of 21.12 */]) {
    assert.ok(shown(printed, line), line);
  }
  // Every print was kept at its record's writing: four files.
  assert.equal(Number((bb.storage.database() as unknown as ImportDatabase).prepare("SELECT count(*) AS n FROM ledger_invoice_prints").get()?.n), 4);
});

const pdfOf = async (call: any, id: string) => text(await call("invoices.print", { id }));

test("режим «по клиенту» на печати — во что он разрешается: ЕС B2B — инверсия и NIF-IVA, вне ЕС — ст. 69 LIVA, Испания — ставка и квота", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  const client = (row: object) => call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент",
    address: "Musterstraße 1, 10115 Berlin", ...row });
  const eu = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }]);
  const euText = await pdfOf(call, eu.id);
  for (const line of ["NIF/VAT: DE999999999 (DE)", "Base imponible: 100,00 EUR", "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE"]) assert.ok(shown(euText, line), line);
  await client({ country: "US", taxId: "98-7654321", taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  const outside = await stand.issue("2026-12-02", [{ description: "Consultoría", minor: "10000" }]);
  assert.ok(shown(await pdfOf(call, outside.id), "Operación no sujeta al IVA español: art. 69 Ley 37/1992 (lugar de realización del servicio)"));
  await client({ country: "ES", taxId: "B00000000", taxKind: "es_business", address: "Calle Real 1, 46001 València" });
  const domestic = await stand.issue("2026-12-03", [{ description: "Consultoría", minor: "10000" }]);
  const domesticText = await pdfOf(call, domestic.id);
  for (const line of ["IVA 21 %: 21,00 EUR", "Total factura: 121,00 EUR"]) assert.ok(shown(domesticText, line), line);
  assert.ok(!domesticText.some(line => line.includes("Sin IVA español")));
});

test("выпуск отклоняется: нет адресов сторон, NIF эмитента, режим «по клиенту» не определяется — с указанием, что заполнить", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель" });
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" });
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]), { code: "invalid",
    message: "Счёт нельзя выпустить — заполните в реестре: адрес предпринимателя «Синтетический предприниматель» (ст. 6.1.e RD 1619/2012); "
      + "NIF предпринимателя «Синтетический предприниматель» (ст. 6.1.d); адрес клиента «Синтетический клиент» (ст. 6.1.e); "
      + "страну или вид налогоплательщика клиента «Синтетический клиент» — без них режим IVA «по клиенту» не определяется." });
  await call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Falsa 1, València" });
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", address: "Musterstraße 1, Berlin" });
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы", minor: "10000", vat: "eu_b2b" }]), { code: "invalid",
    message: "Счёт нельзя выпустить — заполните в реестре: NIF-IVA клиента «Синтетический клиент» — у строки с инверсией (ст. 6.1.m)." });
});

test("налоговый аудит 19: клиент-предприниматель в Испании без NIF — выпуск отклоняется (ст. 6.1.d RD 1619/2012)", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "ES",
    taxKind: "es_business", address: "Calle Real 1, 46001 València" });
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]), { code: "invalid",
    message: "Счёт нельзя выпустить — заполните в реестре: NIF клиента «Синтетический клиент» — клиент-предприниматель в Испании (ст. 6.1.d)." });
  // A private person in Spain: no NIF is required on a full invoice.
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "ES",
    taxKind: "es_individual", address: "Calle Real 1, 46001 València" });
  await stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
});

test("знаки вне шрифта: предпросмотр выпуска и выпуск отклоняются по строкам, примечанию и реестру — «漢» и эмодзи", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы 漢 🙂", minor: "10000" }]), { code: "invalid",
    message: "В документе есть знаки, которые нельзя напечатать: «漢» (U+6F22), «🙂» (U+1F642)." });
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }], { note: "Спасибо 🙂" }), { code: "invalid",
    message: "В документе есть знаки, которые нельзя напечатать: «🙂» (U+1F642)." });
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Клиент 漢", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business", address: "Musterstraße 1, Berlin" });
  // The parties come from the registry too: the client's name with a character outside the font.
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Работы", minor: "10000" }]), { code: "invalid",
    message: "В документе есть знаки, которые нельзя напечатать: «漢» (U+6F22)." });
  assert.deepEqual((await call("invoices.list", { contractId: "deal" })).filter((row: any) => row.state === "issued"), []);
});

test("исправительный счёт печатает по строкам базу, ставку и квоту исправления; полное аннулирование — остатки строк", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  const invoice = await stand.issue("2026-12-01", [{ description: "Soporte local", minor: "50000", vat: "domestic" },
    { description: "Consultoría", minor: "30000", vat: "eu_b2b" }]);
  const id = invoice.id.slice("manual:".length);
  const input = { id, on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor: "-10000" }, { index: 1, minor: "-5000" }] };
  const card = await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  assert.deepEqual(await pdfOf(call, card.rectifications[0].id).then(lines => lines.slice(lines.indexOf("Rectificación:"))), [
    "Rectificación:", "- Soporte local", "Base imponible: -100,00 EUR", "IVA 21 %: -21,00 EUR",
    "- Consultoría", "Base imponible: -50,00 EUR", "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
    "Base imponible de la rectificación: -150,00 EUR", "Cuota de IVA de la rectificación: -21,00 EUR", "Importe de la rectificación: -171,00 EUR"]);
  const voiding = { id, on: "2026-12-21", reason: "Anulación" };
  const voided = await call("invoices.void", { requestId: randomUUID(), ...voiding, confirmation: (await call("invoices.previewVoid", voiding)).token });
  assert.deepEqual(await pdfOf(call, voided.voided.id).then(lines => lines.slice(lines.indexOf("Rectificación:"))), [
    "Rectificación:", "- Anulación total de la factura rectificada", "- Soporte local", "Base imponible: -400,00 EUR", "IVA 21 %: -84,00 EUR",
    "- Consultoría", "Base imponible: -250,00 EUR", "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
    "Base imponible de la rectificación: -650,00 EUR", "Cuota de IVA de la rectificación: -84,00 EUR", "Importe de la rectificación: -734,00 EUR"]);
});

test("аудит K1-тех-10: печать берёт снимок реквизитов на выпуске — позже изменённый клиент на счёте не появляется", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }]);
  (bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_prints");
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Другое имя", country: "US", taxId: "98-7654321",
    taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  const lines = await pdfOf(call, invoice.id);
  for (const line of ["Destinatario: Синтетический клиент", "NIF/VAT: DE999999999 (DE)", "Domicilio: Musterstraße 1, 10115 Berlin",
    "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE"]) assert.ok(shown(lines, line), line);
});

test("ревью 33: примечание в две строки не мешает выпуску и печатается переносом", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }], { note: "Pago a 15 días\nGracias" });
  const lines = await pdfOf(stand.call, invoice.id);
  for (const line of ["Nota: Pago a 15 días", "Gracias"]) assert.ok(shown(lines, line), line);
});

test("ревью 34: клиент-компания из ЕС без NIF-IVA — предупреждение в предпросмотре; выпуск с IVA 21 % только с подтверждением владельца", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, scope } = stand;
  await stand.startEmptyYear(2026);
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "DE", taxKind: "eu_business",
    address: "Musterstraße 1, 10115 Berlin" });
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields: { ...scope, issuedOn: "2026-12-01", period: null, currency: "EUR",
    note: "", lines: [{ description: "Работы", minor: "10000", vat: "client" }] } });
  const id = draft.id.slice("manual:".length);
  const preview = await call("invoices.previewIssue", { id });
  assert.deepEqual(preview.warnings, ["У клиента из ЕС нет NIF-IVA: счёт будет с испанским IVA 21 %."]);
  await assert.rejects(call("invoices.issue", { id, confirmation: preview.token }), { code: "conflict",
    message: "У клиента из ЕС нет NIF-IVA: счёт будет с испанским IVA 21 %. Подтвердите этот выбор при выпуске." });
  const issued = await call("invoices.issue", { id, confirmation: preview.token, acceptSpanishVat: true });
  assert.equal(issued.totalMinor, "12100");
});

test("аудит K1-13: на счёте клиенту — блок оплаты: IBAN и BIC счёта расчётов, срок оплаты по договору", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 15 });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }]);
  const lines = await pdfOf(stand.call, invoice.id);
  assert.deepEqual(lines.slice(lines.indexOf("Forma de pago: transferencia bancaria")),
    ["Forma de pago: transferencia bancaria", "IBAN: ES7921000813610123456789", "BIC: BBVAESMMXXX", "Vencimiento: 16/12/2026"]);
});

test("налоговый аудит 20: услуга 30.09, период 09.2026, выпуск 20.10 — дата операции печатается, 303/349 III квартала, предупреждение о сроке до 15.10", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await stand.startEmptyYear(2026, "deal");
  const fields = { clientId: "client", contractId: "deal", issuedOn: "2026-10-20", operationOn: "2026-09-30", period: "2026-09", currency: "EUR",
    note: "", lines: [{ description: "Consultoría prestada el 30.09.2026", minor: "10000", vat: "client" }] };
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields });
  const id = draft.id.slice("manual:".length);
  const preview = await call("invoices.previewIssue", { id });
  assert.deepEqual(preview.warnings, ["Срок выставления — до 15.10.2026 (ст. 11 RD 1619/2012: до 16-го числа месяца после операции 30.09.2026): счёт выставляется с опозданием."]);
  const issued = await call("invoices.issue", { id, confirmation: preview.token });
  const printed = await pdfOf(call, issued.id);
  for (const line of ["Fecha de expedición: 20/10/2026 | Periodo: 2026-09", "Fecha de operación: 30/09/2026"]) assert.ok(shown(printed, line), line);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.form349.rows.map((row: any) => row.baseMinor), ["10000"]);
  assert.deepEqual(third.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.date, row.baseMinor]), [["2026-09-30", "10000"]]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual([fourth.rows.filter((row: any) => row.kind === "sale"), fourth.form349.rows], [[], []]);
  // The operation is not after the issue, and not in a filed quarter.
  const later = { ...fields, issuedOn: "2026-10-21", operationOn: "2026-10-22" };
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: later }), { code: "invalid" });
});

test("налоговый аудит 20: дата операции в поданном квартале — выпуск отклоняется; период раньше месяца выпуска без даты операции — предупреждение", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await stand.startEmptyYear(2026, "deal");
  const fields = { clientId: "client", contractId: "deal", issuedOn: "2026-10-20", period: "2026-09", currency: "EUR",
    note: "", lines: [{ description: "Consultoría", minor: "10000", vat: "client" }] };
  const draft = await call("invoices.createDraft", { requestId: randomUUID(), fields });
  const preview = await call("invoices.previewIssue", { id: draft.id.slice("manual:".length) });
  assert.deepEqual(preview.warnings, ["Период работ 2026-09 раньше месяца выпуска, а дата операции не задана: в 303 и 349 продажа идёт по дате выпуска 20.10.2026."]);
  const period = "p2026-3";
  await call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year: 2026, code: "3T" });
  await call("taxArchive.add", { kind: "document", id: `${period}-303`, periodId: period, name: "303-3T.pdf", contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: "2026-10-15" });
  await call("taxArchive.add", { kind: "declaration", id: `${period}-d303`, periodId: period, model: "303", formVersion: "2026",
    documentId: `${period}-303`, filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  const filed = await call("invoices.createDraft", { requestId: randomUUID(), fields: { ...fields, operationOn: "2026-09-30" } });
  const id = filed.id.slice("manual:".length);
  await assert.rejects(call("invoices.previewIssue", { id }), { code: "invalid",
    message: "III квартал 2026 подан (303): дата операции 30.09.2026 в поданном периоде. Счёт за неё выставить нужно (RD 1619/2012), но Ledger не выпускает его в поданный период: выставьте его в MacTower и внесите через «Перенос MacTower» — он пойдёт в autoliquidación rectificativa за III квартал 2026 (обязательство в бюджете; «Налоги Испании» → «Исправление поданных деклараций», запись «подана»)." });
});
