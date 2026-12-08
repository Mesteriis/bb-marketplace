// Printed forms (K1c): the invoice with the requisites of art. 6 RD 1619/2012, the rectifying invoice naming the one it
// corrects and why (art. 15), the documents at an invoice; made at issue, kept with the checksum, the same file again.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";
import { inOrder, shown } from "./print-order.ts";

/** The text of the PDF as a reader gets it (pdf.js through the ToUnicode map), line by line. */
async function text(file: { contentBase64: string }) {
  const { text: pages } = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true });
  return String(pages).split("\n").map(line => line.trim());
}

test("печать: счёт DEAL/2026/1 с реквизитами, исправительный DEAL/2026/R/1 со ссылкой и причиной, акт и квитанция; повтор — тот же файл", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  await call("registry.update", { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Falsa 1, Valencia" });
  // The contract's language (small slice 2): Spanish for this client from the EU.
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, documentLanguage: "es" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría diciembre", minor: "785600", vat: "eu_b2b" },
    { description: "Soporte local", minor: "10000", vat: "domestic" }]);
  const first = await call("invoices.print", { id: invoice.id });
  const pdf = await text(first);
  assert.ok(Buffer.from(first.contentBase64, "base64").toString("latin1").startsWith("%PDF-1.4"));
  // Form 2 (08.12.2026): the issuer, the title and the number, the plate, the recipient and the dates, the lines.
  inOrder(pdf, ["EMISOR Synthetic Autónomo NIF/VAT: X1234567L Calle Falsa 1, Valencia", "FACTURA DEAL/2026/1 NÚMERO DE FACTURA",
    "TOTAL FACTURA 7.977,00 EUR FORMA DE PAGO Transferencia bancaria REFERENCIA DE PAGO Factura DEAL/2026/1",
    "DESTINATARIO Синтетический клиент NIF/VAT: DE999999999 (DE) Musterstraße 1, 10115 Berlin", "FECHAS Fecha de expedición 01/12/2026",
    "CONCEPTO CANT. PRECIO UNITARIO BASE IMPONIBLE TIPO IVA CUOTA IVA",
    "Consultoría diciembre 1 7.856,00 EUR 7.856,00 EUR — ¹ —", "Soporte local 1 100,00 EUR 100,00 EUR 21 % 21,00 EUR",
    // The mention is the footnote under the table, its marker in the rate column.
    "¹ Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
    "Base imponible total 7.956,00 EUR", "Cuota IVA total 21,00 EUR", "Total factura 7.977,00 EUR",
    "DATOS BANCARIOS IBAN ES79 2100 0813 6101 2345 6789 SWIFT/BIC BBVAESMMXXX DIVISA DEL PAGO EUR BENEFICIARIO Synthetic Autónomo BANCO DEL BENEFICIARIO BBVA",
    "FIRMA Synthetic Autónomo", "Synthetic Autónomo · NIF X1234567L DEAL/2026/1 · Página 1 de 1"]);
  assert.equal(first.name, "DEAL-2026-1.pdf");
  assert.deepEqual(await call("invoices.print", { id: invoice.id }), first);

  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Descuento acordado", lines: [{ index: 0, minor: "-100000" }] };
  const corrected = await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  const rectifying = await text(await call("invoices.print", { id: corrected.rectifications[0].id }));
  inOrder(rectifying, ["FACTURA RECTIFICATIVA DEAL/2026/R/1 NÚMERO DE FACTURA", "IMPORTE DE LA RECTIFICACIÓN -1.000,00 EUR",
    "FECHAS Fecha de expedición 21/12/2026 Factura rectificada DEAL/2026/1 de 01/12/2026 Tipo rectificación por diferencias Motivo Descuento acordado",
    "Importe de la rectificación -1.000,00 EUR"]);

  const act = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" });
  const made = await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: invoice.id, kind: "act", on: "2026-12-21", confirmation: act.token });
  const actText = await text(await call("invoices.print", { id: made.id }));
  assert.ok(shown(actText, "Número DEAL/2026/1/1"));
  // Tax audit, documents: the act is the issuer's; it does not pass for the client's acceptance unless signed.
  assert.ok(!actText.some(line => line.includes("de conformidad")), "акт не утверждает согласие клиента");
  inOrder(actText, ["Documento emitido por el prestador.", "No acredita la conformidad del cliente salvo su firma.",
    "Conforme, el cliente (firma y fecha):"]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const receipt = (await call("invoices.documents", { invoiceId: invoice.id })).find((row: any) => row.kind === "receipt");
  const printed = await text(await call("invoices.print", { id: receipt.id }));
  inOrder(printed, ["RECIBO DE PAGO", "Número DEAL/2026/1/2", "Importe recibido 100,00 EUR", "Pendiente tras el pago 7.877,00 EUR" /* the rest on the payment's date 10.12, before the rectification of 21.12 */]);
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
  // A client outside Spain, no language set: English, the requisites and the mention in Spanish beside.
  inOrder(euText, ["NIF/VAT: DE999999999 (DE)", "Consultoría 1 100.00 EUR 100.00 EUR — ¹ —",
    "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE (Reverse charge: the recipient accounts for the VAT)"]);
  await client({ country: "US", taxId: "98-7654321", taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  const outside = await stand.issue("2026-12-02", [{ description: "Consultoría", minor: "10000" }]);
  assert.ok(shown(await pdfOf(call, outside.id), "Operación no sujeta al IVA español: art. 69 Ley 37/1992 (lugar de realización del servicio) "
    + "(Not subject to Spanish VAT: place of supply outside Spain)"));
  await client({ country: "ES", taxId: "B00000000", taxKind: "es_business", address: "Calle Real 1, 46001 València" });
  const domestic = await stand.issue("2026-12-03", [{ description: "Consultoría", minor: "10000" }]);
  const domesticText = await pdfOf(call, domestic.id);
  // A Spanish client: Spanish by default.
  inOrder(domesticText, ["FACTURA", "Consultoría 1 100,00 EUR 100,00 EUR 21 % 21,00 EUR", "Total factura 121,00 EUR"]);
  assert.equal(shown(domesticText, "INVOICE"), false);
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
  const corrected = await pdfOf(call, card.rectifications[0].id);
  inOrder(corrected, ["Soporte local 1 -100.00 EUR -100.00 EUR 21 % -21.00 EUR", "Consultoría 1 -50.00 EUR -50.00 EUR — ¹ —",
    // The labels too long to stand beside the amount put their Spanish on the next line.
    "Taxable base of the correction / -150.00 EUR", "Base imponible de la rectificación", "VAT of the correction / -21.00 EUR",
    "Cuota IVA de la rectificación", "Amount of the correction / -171.00 EUR", "Importe de la rectificación"]);
  const voiding = { id, on: "2026-12-21", reason: "Anulación" };
  const voided = await call("invoices.void", { requestId: randomUUID(), ...voiding, confirmation: (await call("invoices.previewVoid", voiding)).token });
  const whole = await pdfOf(call, voided.voided.id);
  inOrder(whole, ["Whole invoice cancelled / Anulación total de la factura rectificada", "Soporte local 1 -400.00 EUR -400.00 EUR 21 % -84.00 EUR",
    "Consultoría 1 -250.00 EUR -250.00 EUR — ¹ —", "Taxable base of the correction / -650.00 EUR Base imponible de la rectificación",
    "VAT of the correction / -84.00 EUR Cuota IVA de la rectificación", "Amount of the correction / -734.00 EUR Importe de la rectificación"]);
});

test("аудит K1-тех-10: печать берёт снимок реквизитов на выпуске — позже изменённый клиент на счёте не появляется", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }]);
  (bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_prints");
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Другое имя", country: "US", taxId: "98-7654321",
    taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  const lines = await pdfOf(call, invoice.id);
  inOrder(lines, ["RECIPIENT / DESTINATARIO Синтетический клиент NIF/VAT: DE999999999 (DE) Musterstraße 1, 10115 Berlin",
    "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE"]);
  assert.equal(shown(lines, "Другое имя"), false);
});

test("ревью 33: примечание в две строки не мешает выпуску и печатается переносом", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000" }], { note: "Pago a 15 días\nGracias" });
  const lines = await pdfOf(stand.call, invoice.id);
  assert.ok(shown(lines, "NOTE / NOTA Pago a 15 días Gracias"));
  assert.ok(lines.includes("Pago a 15 días") && lines.includes("Gracias"), "две строки примечания");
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
  // Form 2: the due date, the method and the reference on the plate; the IBAN in groups of four in the bank details.
  inOrder(lines, ["INVOICE TOTAL / TOTAL FACTURA 100.00 EUR DUE DATE 16/12/2026 METHOD Bank transfer REFERENCE Invoice DEAL/2026/1",
    "BANK DETAILS / DATOS BANCARIOS IBAN ES79 2100 0813 6101 2345 6789 SWIFT/BIC BBVAESMMXXX PAYMENT CURRENCY EUR BENEFICIARY Синтетический предприниматель BENEFICIARY BANK BBVA"]);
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
  inOrder(printed, ["Issue date / Fecha de expedición 20/10/2026", "Date of supply / Fecha de operación 30/09/2026", "Period September 2026"]); // small slice 9, item 2: the period in words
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
