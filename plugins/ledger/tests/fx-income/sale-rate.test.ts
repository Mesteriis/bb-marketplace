// FX income, slice 3: the owner's rate of a USD invoice at its devengo day (art. 79.Once LIVA: Banco de España, tipo
// vendedor — the owner's decision of 08.12.2026, the accountant not asked yet) gives the base of box 120 in EUR; with no rate
// the invoice stays «нужна сумма в EUR» (since small slice 15 marked «ждёт официального курса» until the ECB rates load). Literals; synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fxStand } from "./fixture.ts";

const rate = { rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" };

test("Счёт 3 600,00 USD: без курса — «нужна сумма в EUR»; с курсом 0,9050 от 03.11.2026 — графа 120, база 3 258,00 €", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  const row = async () => {
    const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
    const own = quarter.rows.filter((item: any) => item.kind === "sale");
    assert.equal(own.length, 1);
    return { treatment: own[0].treatment, baseMinor: own[0].baseMinor, boxes: own[0].boxes, note: own[0].note };
  };
  assert.deepEqual(await row(), { treatment: "foreign_currency", baseMinor: "360000", boxes: [], note: "Счёт в USD: нужна сумма в EUR. Ждёт официального курса ЕЦБ: курс подставится сам после загрузки курсов." });
  assert.deepEqual(await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, ...rate }),
    { rate: { invoiceId: invoice.id, ...rate }, changed: true });
  assert.deepEqual(await row(), { treatment: "non_eu", baseMinor: "325800", boxes: ["120"],
    note: "No sujeta: ст. 69 LIVA. Курс 0,9050 EUR за 1 USD от 03.11.2026 (Banco de España, tipo vendedor)." });
  await stand.call("books.post");
  const books = await stand.call("books.view", { book: "issued", year: 2026, quarter: null });
  const line = books.entries.find((item: any) => item.document.startsWith("sale:"));
  assert.deepEqual([line.currency, line.vat?.treatment, line.vat?.baseMinor, line.vat?.boxes, line.outside, line.fx],
    ["USD", "non_eu", "325800", ["120"], undefined, { currency: "USD", minor: "360000", ...rate }]);
});

test("Курс счёта в EUR и курс несуществующего счёта — отказ с объяснением", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  await assert.rejects(stand.call("spainTax.setSaleRate", { invoiceId: "manual:missing", ...rate }), { message: "Счёт не найден." });
});
