// Pictures of the printed forms (small slice 2): invoices in English and Spanish, their rectifying invoices, a long invoice
// over two pages, an act, a receipt, a time report and a compensation annex — made through the server (or by the same
// documents and layout) on synthetic data, every page rendered by macOS PDFKit (tests/invoices/render-pages.swift), a
// renderer other than the pdf.js the tests read text with.
// Run: PDF_SHOTS=<dir> node --test tests/invoices/pdf-shots.ts — writes <form>.pdf and <form>-<page>.png there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractText, getDocumentProxy } from "unpdf";
import { attachedDocument } from "../../src/core/invoices/print-document.ts";
import { layoutPdf } from "../../src/adapters/bb/billing/layout-pdf.ts";
import { readInvoiceCatalog } from "../../src/adapters/bb/invoices/catalog.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

const dir = process.env.PDF_SHOTS;
const renderer = fileURLToPath(new URL("./render-pages.swift", import.meta.url));

test("печатные формы: каждая страница отрисована, en и es, обычный, исправительный, длинный, документы", { skip: !dir, timeout: 600_000 }, async t => {
  mkdirSync(dir!, { recursive: true });
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  const files: [string, Buffer][] = [];
  const print = async (name: string, id: string) => files.push([name, Buffer.from((await call("invoices.print", { id })).contentBase64, "base64")]);
  const rectify = async (invoice: { id: string }, lines: { index: number; minor: string }[], reason: string) => {
    const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason, lines, ground: "price_change" };
    return (await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token })).rectifications.at(-1);
  };
  await call("registry.update", { kind: "business", id: "biz", name: "Synthetic Autónomo — Consultoría Técnica Integral", taxId: "X1234567L",
    address: "Calle Sintética, 1, 3.º 2.ª, 46001 València" });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 30 });

  // English (a client in Germany, no language set): reverse charge, payment block.
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", country: "DE", taxId: "DE999999999", taxKind: "eu_business",
    name: "Synthetische Lösungen GmbH", address: "Musterstraße 1, 10115 Berlin, Deutschland" });
  const english = await stand.issue("2026-12-01", [{ description: "Consulting services, November 2026: architecture review and implementation support", minor: "480000", vat: "eu_b2b" },
    { description: "Workshop on site (2 days)", minor: "120000", vat: "eu_b2b" }], { period: "2026-11", note: "Thank you for your business." });
  await print("factura-en", english.id);
  await print("rectificativa-en", (await rectify(english, [{ index: 0, minor: "-48000" }], "Agreed 10 % discount on the November services")).id);
  const act = await call("invoices.previewDocument", { invoiceId: english.id, kind: "act", on: "2026-12-21" });
  await print("acta-en", (await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: english.id, kind: "act", on: "2026-12-21", confirmation: act.token })).id);

  // A long invoice over two pages: eighteen lines with long names in Cyrillic and Spanish.
  const long = await stand.issue("2026-12-02", Array.from({ length: 18 }, (_, index) => ({ minor: String(123456 + index * 1000), vat: "eu_b2b",
    description: `Servicios de consultoría técnica — línea ${index + 1}: análisis, diseño e implantación · Этап ${index + 1}, сопровождение` })));
  await print("factura-larga-en", long.id);

  // Spanish (a Spanish client): IVA 21 %, the date of the operation, the client's IRPF retention, a suplido.
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", country: "ES", taxId: "B99999999", taxKind: "es_business",
    name: "Cliente Sintético, Servicios Integrales S.L.", address: "Calle Real 1, 46001 València" });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 30, irpfRetention: "15" });
  const spanish = await stand.issue("2026-12-10", [{ description: "Honorarios de consultoría, noviembre de 2026", minor: "250000", vat: "domestic", rate: "21" },
    { description: "Mantenimiento de la aplicación de facturación", minor: "60000", vat: "domestic", rate: "21" }], { operationOn: "2026-11-30", period: "2026-11" });
  await print("factura-es", spanish.id);
  // A part of an invoice with a retention is not rectified yet (the core refuses): the rectifying one corrects an invoice without it.
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, paymentTermDays: 30 });
  const plain = await stand.issue("2026-12-11", [{ description: "Mantenimiento de la aplicación de facturación, diciembre", minor: "60000", vat: "domestic", rate: "21" }]);
  await print("rectificativa-es", (await rectify(plain, [{ index: 0, minor: "-10000" }], "Descuento acordado por retraso en la entrega")).id);
  await stand.pay("r1", [{ invoiceId: spanish.id, minor: "10000" }]);
  const receipt = (await call("invoices.documents", { invoiceId: spanish.id })).find((row: any) => row.kind === "receipt");
  await print("recibo-es", receipt.id);

  // The time report and the compensation annex: the same documents and layout on the invoice's view, synthetic contents.
  const view = readInvoiceCatalog(bb.storage.database() as unknown as ImportDatabase).invoices.find(row => row.id === spanish.id)!;
  const parties = { issuer: { name: "Synthetic Autónomo", taxId: "X1234567L", address: "València", country: "ES" },
    recipient: { name: "Cliente Sintético S.L.", taxId: "B99999999", address: "València", country: "ES" }, treatment: "domestic" as const };
  files.push(["informe-tiempo-es", layoutPdf(attachedDocument(view, { number: "DEAL/2026/3/3", kind: "time_report", on: "2026-12-21", content: {
    month: "2026-11", version: 2, calculation: { lines: [{ projectId: "alpha-proyecto-señal", rates: [{ seconds: 151200, rate: { minor: "4500", currency: "EUR" } }] },
      { projectId: "beta", rates: [{ seconds: 36000, rate: { minor: "5000", currency: "EUR" } }] }] } } }, parties, "es"))]);
  files.push(["anexo-gastos-es", layoutPdf(attachedDocument(view, { number: "DEAL/2026/3/4", kind: "compensations", on: "2026-12-21", content: {
    totalMinor: "48550", lines: [{ description: "Billetes Valencia — Berlín, viaje al cliente", minor: "32050" },
      { description: "Alojamiento: hotel en Berlín, 2 noches", minor: "16500" }] } }, parties, "es"))]);

  for (const [name, pdf] of files) {
    assert.ok(pdf.length < 300 * 1024, `${name}: ${pdf.length}`);
    const path = resolve(dir!, `${name}.pdf`);
    writeFileSync(path, pdf);
    execFileSync("swift", [renderer, path, resolve(dir!, name)], { stdio: "ignore" });
    const document = await getDocumentProxy(new Uint8Array(pdf));
    const { text } = await extractText(document, { mergePages: true });
    if (name === "factura-larga-en") assert.equal(document.numPages, 2, name);
    assert.ok(String(text).length > 200, name);
  }
});
