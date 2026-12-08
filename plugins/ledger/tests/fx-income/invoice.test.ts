// FX income, slice 1: a USD invoice to a client outside the EU — draft, issue and the PDF in English with the note that
// the service is not subject to Spanish IVA (art. 69 LIVA; RD 1619/2012 art. 2.1, 12.1). Literals; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { fxStand } from "./fixture.ts";

const text = async (file: { contentBase64: string }) =>
  (await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(file.contentBase64, "base64"))), { mergePages: true })).text;

test("Счёт октября 2026 в USD клиенту в Грузии: 120 ч × 30,00 = 3 600,00 USD, серия договора, PDF с отметкой о необложении", async t => {
  const stand = await fxStand(t, []);
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026: 120 h × 30.00 USD", minor: "360000" }], "2026-10");
  assert.deepEqual([invoice.number, invoice.currency, invoice.totalMinor], ["1", "USD", "360000"]);
  const pdf = await text(await stand.call("invoices.print", { id: invoice.id }));
  for (const piece of ["DEV/2026/1", "3,600.00", "USD", "69"]) assert.ok(pdf.includes(piece), `в PDF нет «${piece}»:\n${pdf}`);
});
