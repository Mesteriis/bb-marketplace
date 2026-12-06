// Small slice 2, item 3: the laid-out invoice PDF. The language is the contract's (en / es), by default Spanish for a
// Spanish client and English for any other; what RD 1619/2012 art. 6 asks for and the tax mentions are in Spanish — on
// an English document with the English beside. The payment block names the contract's settlement account (its IBAN is in
// the PDF, never in a journal). A long invoice runs over pages with the table's header again and every amount whole. A
// print kept before is never made again. Synthetic data only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function read(file: { contentBase64: string }) {
  const document = await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64")));
  const { text } = await extractText(document, { mergePages: true });
  return { pages: document.numPages, text: String(text).replace(/\s+/gu, " ") };
}
const iban = "ES7921000813610123456789";
const spanishClient = { kind: "client", id: "client", businessId: "biz", name: "Cliente Sintético S.L.", country: "ES", taxId: "B99999999",
  taxKind: "es_business", address: "Calle Real 1, 46001 València" };

test("испанский клиент: счёт на испанском — реквизиты ст. 6, ставка и квота по строкам, удержание IRPF, блок оплаты с назначением платежа", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await call("registry.update", spanishClient);
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 30, irpfRetention: "15" });
  const invoice = await stand.issue("2026-12-10", [{ description: "Honorarios de consultoría", minor: "100000", vat: "domestic", rate: "21" }],
    { operationOn: "2026-11-30", period: "2026-11" });
  const { text } = await read(await call("invoices.print", { id: invoice.id }));
  for (const fragment of ["FACTURA", "Número de factura DEAL/2026/1", "Fecha de expedición 10/12/2026", "Fecha de operación 30/11/2026", "Periodo 2026-11",
    "EMISOR Синтетический предприниматель NIF/VAT: X1234567L Calle Sintética 1, 46001 València",
    "DESTINATARIO Cliente Sintético S.L. NIF/VAT: B99999999 (ES) Calle Real 1, 46001 València",
    "Concepto Cant. Precio unitario Base imponible Tipo IVA Cuota IVA", "Honorarios de consultoría 1 1.000,00 EUR 1.000,00 EUR 21 % 210,00 EUR",
    "Base imponible total 1.000,00 EUR", "Cuota IVA total 210,00 EUR", "Total factura 1.210,00 EUR", "Retención IRPF 15 % -150,00 EUR", "Total a pagar 1.060,00 EUR",
    "PAGO Forma de pago transferencia bancaria Beneficiario Синтетический предприниматель", `IBAN ${iban}`, "BIC BBVAESMMXXX", "Vencimiento 09/01/2027",
    "Concepto de la transferencia Factura DEAL/2026/1", "DEAL/2026/1 · Página 1 de 1"]) assert.ok(text.includes(fragment), fragment);
  assert.equal(/INVOICE|Taxable base/u.test(text), false);
});

test("клиент из ЕС: по умолчанию английский, реквизиты и инверсия — по-испански рядом; язык договора «es» печатает по-испански", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  const first = await stand.issue("2026-12-01", [{ description: "Consulting services", minor: "250000", vat: "eu_b2b" }]);
  const { text } = await read(await call("invoices.print", { id: first.id }));
  for (const fragment of ["INVOICE / FACTURA", "Invoice number / Número de factura DEAL/2026/1", "Issue date / Fecha de expedición 01/12/2026",
    "ISSUER / EMISOR", "RECIPIENT / DESTINATARIO", "NIF/VAT: DE999999999 (DE)",
    "Description / Concepto Qty Unit price / Precio unitario Taxable base / Base imponible VAT rate / Tipo IVA VAT amount / Cuota IVA",
    "Consulting services 1 2,500.00 EUR 2,500.00 EUR — ¹ —",
    "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE (Reverse charge: the recipient accounts for the VAT)",
    "Total taxable base / Base imponible total 2,500.00 EUR", "Invoice total / Total factura 2,500.00 EUR",
    "Payment reference Invoice DEAL/2026/1", "DEAL/2026/1 · Page 1 of 1"]) assert.ok(text.includes(fragment), fragment);
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, documentLanguage: "es" });
  const second = await stand.issue("2026-12-02", [{ description: "Consulting services", minor: "250000", vat: "eu_b2b" }]);
  const spanish = (await read(await call("invoices.print", { id: second.id }))).text;
  for (const fragment of ["FACTURA", "Número de factura DEAL/2026/2", "Consulting services 1 2.500,00 EUR 2.500,00 EUR — ¹ —",
    "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE", "Concepto de la transferencia Factura DEAL/2026/2"]) assert.ok(spanish.includes(fragment), fragment);
  assert.equal(spanish.includes("Reverse charge"), false);
  // The first invoice's print was kept at its issue: the contract's later language does not reprint it.
  assert.equal((await read(await call("invoices.print", { id: first.id }))).text, text);
});

test("длинный счёт: 40 строк на нескольких страницах — шапка таблицы на каждой, суммы целые, номер страницы", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const lines = Array.from({ length: 40 }, (_, index) => ({ minor: String(123456 + index * 1000), vat: "eu_b2b",
    description: `Servicios de consultoría técnica — línea ${index + 1}: análisis, diseño e implantación · Этап ${index + 1}, сопровождение проекта` }));
  const invoice = await stand.issue("2026-12-01", lines);
  const { pages, text } = await read(await stand.call("invoices.print", { id: invoice.id }));
  assert.ok(pages >= 2, String(pages));
  const header = "Description / Concepto Qty Unit price / Precio unitario Taxable base / Base imponible VAT rate / Tipo IVA VAT amount / Cuota IVA";
  assert.equal(text.split(header).length - 1, pages);
  for (let index = 0; index < 40; index++) {
    const amount = `${(1234.56 + index * 10).toLocaleString("en-US", { minimumFractionDigits: 2 })} EUR`;
    assert.ok(text.includes(`1 ${amount} ${amount} — ¹ —`), amount);
  }
  for (let page = 1; page <= pages; page++) assert.ok(text.includes(`DEAL/2026/1 · Page ${page} of ${pages}`), String(page));
  // The reverse-charge mention once, as the footnote its marker points to.
  assert.equal(text.split("Inversión del sujeto pasivo").length - 1, 1);
  assert.ok(text.includes("¹ Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE (Reverse charge: the recipient accounts for the VAT)"));
});

test("IBAN — только в PDF: ни в одном журнале его нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 30 });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consulting", minor: "10000", vat: "eu_b2b" }]);
  assert.ok((await read(await stand.call("invoices.print", { id: invoice.id }))).text.includes(`IBAN ${iban}`));
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const journals = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE '%journal%'").all().map(row => String(row.name));
  assert.ok(journals.length > 0);
  for (const table of journals) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    assert.equal(JSON.stringify(rows).includes(iban), false, table);
  }
});

test("печать, сохранённая прежней версией, не перевыпускается: те же байты и тот же хеш", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-01", [{ description: "Consulting", minor: "10000", vat: "eu_b2b" }]);
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  // A print of an earlier version (any bytes with their checksum), kept before this one.
  const earlier = Buffer.from("%PDF-1.4\n% печать прежней версии\n%%EOF\n");
  const sha256 = createHash("sha256").update(earlier).digest("hex");
  db.prepare("UPDATE ledger_invoice_prints SET body=?, pdf=? WHERE id=?").run(JSON.stringify({ id: invoice.id, name: "DEAL-2026-1.pdf", sha256,
    bytes: earlier.length, printedAt: "2026-12-01T10:00:00.000Z" }), earlier, invoice.id);
  const printed = await stand.call("invoices.print", { id: invoice.id });
  assert.deepEqual([printed.sha256, Buffer.from(printed.contentBase64, "base64")], [sha256, earlier]);
});
