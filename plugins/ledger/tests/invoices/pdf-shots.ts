// Pictures of the printed forms (K1c): every form made through the server on synthetic data — an invoice of 30 lines
// with long names in Cyrillic and Spanish, its rectifying invoice, an act, a receipt, a time report and a compensation
// annex — is rendered page 1 by macOS PDFKit (`sips`), a renderer other than the pdf.js the tests read text with.
// Run: PDF_SHOTS=<dir> node --test tests/invoices/pdf-shots.ts — writes <form>.pdf and <form>.png there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { documentForm } from "../../src/core/invoices/forms.ts";
import { documentPdf, pageTextWidth } from "../../src/adapters/bb/billing/pdf.ts";
import { readInvoiceCatalog } from "../../src/adapters/bb/invoices/catalog.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { extractText, getDocumentProxy } from "unpdf";
import { settlementStand } from "../settlements/fixture.ts";

const dir = process.env.PDF_SHOTS;

test("печатные формы: первая страница каждой отрисована, текст в полях", { skip: !dir }, async t => {
  mkdirSync(dir!, { recursive: true });
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  await call("registry.update", { kind: "business", id: "biz", name: "Synthetic Autónomo — Consultoría Técnica Integral, Señalización y Diseño",
    taxId: "X1234567L", address: "Carrer de la Concòrdia, 12, 3.º 2.ª, 46001 València" });
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", country: "DE", taxId: "DE999999999", taxKind: "eu_business",
    name: "Общество с ограниченной ответственностью «Синтетические решения, консалтинг и сопровождение проектов»",
    address: "Musterstraße 1, 10115 Berlin, Deutschland" });
  const lines = Array.from({ length: 30 }, (_, index) => ({ minor: String((index + 1) * 10000), vat: index % 5 === 4 ? "domestic" : "eu_b2b",
    description: `Servicios de consultoría técnica y desarrollo — línea ${index + 1}: análisis, diseño e implantación · Этап ${index + 1}, сопровождение` }));
  const invoice = await stand.issue("2026-12-01", lines);
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Descuento acordado por retraso en la entrega (art. 15 RD 1619/2012)",
    lines: [{ index: 0, minor: "-5000" }, { index: 1, minor: "-2500" }] };
  const corrected = await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  const act = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" });
  const made = await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: invoice.id, kind: "act", on: "2026-12-21", confirmation: act.token });
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const receipt = (await call("invoices.documents", { invoiceId: invoice.id })).find((row: any) => row.kind === "receipt");
  const files: [string, Buffer][] = [];
  for (const [name, id] of [["factura", invoice.id], ["rectificativa", corrected.rectifications[0].id], ["acta", made.id], ["recibo", receipt.id]]) {
    files.push([name, Buffer.from((await call("invoices.print", { id })).contentBase64, "base64")]);
  }
  // The time report and the compensation annex: the same forms and generator on the invoice's view, synthetic contents.
  const view = readInvoiceCatalog(bb.storage.database() as unknown as ImportDatabase).invoices.find(row => row.id === invoice.id)!;
  const parties = { issuer: { name: "Synthetic Autónomo", taxId: "X1234567L", address: "València", country: "ES" },
    recipient: { name: "ООО «Синтетические решения»", taxId: "DE999999999", address: "Berlin", country: "DE" }, treatment: "eu_b2b" as const };
  files.push(["informe-tiempo", documentPdf(documentForm(view, { number: "DEAL/2026/1/3", kind: "time_report", on: "2026-12-21", content: {
    month: "2026-11", version: 2, calculation: { lines: [{ projectId: "alpha-proyecto-señal", rates: [{ seconds: 151200, rate: { minor: "4500", currency: "EUR" } }] },
      { projectId: "beta", rates: [{ seconds: 36000, rate: { minor: "5000", currency: "EUR" } }] }] } } }, parties))]);
  files.push(["anexo-gastos", documentPdf(documentForm(view, { number: "DEAL/2026/1/4", kind: "compensations", on: "2026-12-21", content: {
    totalMinor: "48550", lines: [{ description: "Билеты Валенсия — Берлин, поездка к клиенту", minor: "32050" },
      { description: "Alojamiento: hotel en Berlín, 2 noches", minor: "16500" }] } }, parties))]);

  for (const [name, pdf] of files) {
    assert.ok(pdf.length < 300 * 1024, `${name}: ${pdf.length}`);
    const path = resolve(dir!, `${name}.pdf`);
    writeFileSync(path, pdf);
    execFileSync("sips", ["-s", "format", "png", "-s", "dpiWidth", "144", "-s", "dpiHeight", "144", path, "--out", resolve(dir!, `${name}.png`)], { stdio: "ignore" });
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    const rows = String(text).split("\n");
    assert.ok(!String(text).includes("?"), `${name}: «?» в тексте`);
    for (const row of rows) assert.ok(pageTextWidth(row) <= 507, `${name}: ${row}`);
  }
});
