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
  assert.ok(shown(await text(await call("invoices.print", { id: made.id })), "Número: DEAL/2026/1/1"));
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const receipt = (await call("invoices.documents", { invoiceId: invoice.id })).find((row: any) => row.kind === "receipt");
  const printed = await text(await call("invoices.print", { id: receipt.id }));
  for (const line of ["RECIBO DE PAGO", "Número: DEAL/2026/1/2", "Importe recibido: 100,00 EUR", "Pendiente tras el pago: 6877,00 EUR"]) {
    assert.ok(shown(printed, line), line);
  }
  // Every print was kept at its record's writing: four files.
  assert.equal(Number((bb.storage.database() as unknown as ImportDatabase).prepare("SELECT count(*) AS n FROM ledger_invoice_prints").get()?.n), 4);
});

test("печать: имя клиента со знаком, которого нет в шрифте, — отказ с названием знака; счёт выпущен, файл не сохранён", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente 漢", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business" });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "10000", vat: "eu_b2b" }]);
  await assert.rejects(call("invoices.print", { id: invoice.id }), { message: /В документе есть знаки, которые нельзя напечатать: «漢» \(U\+6F22\)\./u });
  assert.equal(Number((bb.storage.database() as unknown as ImportDatabase).prepare("SELECT count(*) AS n FROM ledger_invoice_prints").get()?.n), 0);
});
