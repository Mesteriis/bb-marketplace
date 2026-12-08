// Quantity and unit price of an invoice line (the task of form 2, item 3): optional, together; quantity × price,
// rounded half up to the currency's minor unit, is the line's sum, else a refusal that says what does not add up.
// Expected values are written by hand from the rule, never computed by it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineAmountMinor, quantityRefusal, quantityText, unitPriceText } from "../../src/core/invoices/line-quantity.ts";

test("количество × цена: округление до цента по правилу «половина — вверх», границы", () => {
  assert.equal(lineAmountMinor("7.5", "45.5", "EUR"), 34125n);
  assert.equal(lineAmountMinor("3", "0.3333", "EUR"), 100n); // 0,9999 → 1,00
  assert.equal(lineAmountMinor("1", "0.005", "EUR"), 1n); // ровно половина цента — вверх
  assert.equal(lineAmountMinor("1", "0.0049", "EUR"), 0n);
  assert.equal(lineAmountMinor("0.001", "0.0001", "EUR"), 0n);
  assert.equal(lineAmountMinor("160", "62.5", "EUR"), 1000000n);
  assert.equal(lineAmountMinor("2.5", "1", "JPY"), 3n); // без дробной единицы: 2,5 → 3
  assert.equal(lineAmountMinor("12.345", "6.7891", "EUR"), 8381n); // 83,8114395 → 83,81
});

test("количество и цена: отказы с понятным текстом", () => {
  assert.equal(quantityRefusal({ minor: "34125", quantity: { value: "7.5", unit: "h" }, unitPrice: "45.5" }, 0, "EUR"), null);
  assert.equal(quantityRefusal({ minor: "34000", quantity: { value: "7.5", unit: "h" }, unitPrice: "45.5" }, 1, "EUR"),
    "Строка 2: 7,5 h × 45,50 EUR = 341,25 EUR, а сумма строки — 340,00 EUR. Исправьте количество, цену или сумму.");
  assert.equal(quantityRefusal({ minor: "100", quantity: { value: "3" } }, 0, "EUR"),
    "Строка 1: укажите и количество, и цену за единицу без налога — или ни того, ни другого.");
  assert.equal(quantityRefusal({ minor: "100", unitPrice: "1" }, 2, "EUR"),
    "Строка 3: укажите и количество, и цену за единицу без налога — или ни того, ни другого.");
  assert.equal(quantityRefusal({ minor: "100", quantity: { value: "1" }, unitPrice: "1", calculation: { month: "2026-11", version: 1 } }, 0, "EUR"),
    "Строка 1 — расчёт месяца: она печатается как прежде, количество и цену за единицу у неё не указывают.");
  assert.equal(quantityRefusal({ minor: "100" }, 0, "EUR"), null);
});

test("количество и цена в печати: по языку документа, цена — не меньше двух знаков после запятой", () => {
  assert.equal(quantityText({ value: "7.5", unit: "h" }, "es"), "7,5 h");
  assert.equal(quantityText({ value: "1250" }, "en"), "1,250");
  assert.equal(quantityText({ value: "1250.125", unit: "kg" }, "es"), "1.250,125 kg");
  assert.equal(unitPriceText("45.5", "EUR", "es"), "45,50 EUR");
  assert.equal(unitPriceText("0.3333", "EUR", "en"), "0.3333 EUR");
  assert.equal(unitPriceText("1200", "EUR", "en"), "1,200.00 EUR");
  assert.equal(unitPriceText("1200.1", "JPY", "en"), "1,200.1 JPY");
});

test("количество и цена на сервере: отказ при расхождении, печать формы 2, исправление — 1 × поправка, строка без них — как прежде", { timeout: 120_000 }, async t => {
  const { settlementStand } = await import("../settlements/fixture.ts");
  const { extractText, getDocumentProxy } = await import("unpdf");
  const { inOrder } = await import("../invoices/print-order.ts");
  const { randomUUID } = await import("node:crypto");
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const text = async (id: string) => String((await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(
    (await stand.call("invoices.print", { id })).contentBase64, "base64"))), { mergePages: true })).text);
  await assert.rejects(stand.issue("2026-12-01", [{ description: "Consultoría", minor: "34000", quantity: { value: "7.5", unit: "h" }, unitPrice: "45.5" } as never]),
    { message: "Строка 1: 7,5 h × 45,50 EUR = 341,25 EUR, а сумма строки — 340,00 EUR. Исправьте количество, цену или сумму." });
  const invoice = await stand.issue("2026-12-01", [{ description: "Consultoría", minor: "34125", quantity: { value: "7.5", unit: "h" }, unitPrice: "45.5" } as never,
    { description: "Soporte", minor: "10000" }], {}, false);
  inOrder(await text(invoice.id), ["Consultoría 7.5 h 45.50 EUR 341.25 EUR — ¹ —", "Soporte 1 100.00 EUR 100.00 EUR — ¹ —", "Invoice total / Total factura 441.25 EUR"]);
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor: "-4125" }] };
  const card = await stand.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await stand.call("invoices.previewRectify", input)).token });
  inOrder(await text(card.rectifications[0].id), ["Consultoría 1 -41.25 EUR -41.25 EUR — ¹ —"]);
});

test("проверка 1, п. 6: ноль, минус, лишние знаки, длинная единица — отказ сервера по причине, а не общий текст", { timeout: 120_000 }, async t => {
  const { settlementStand } = await import("../settlements/fixture.ts");
  const { randomUUID } = await import("node:crypto");
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  const draft = (quantity: object, unitPrice: string) => stand.call("invoices.createDraft", { requestId: randomUUID(), fields: { ...stand.scope,
    issuedOn: "2026-12-01", period: null, currency: "EUR", note: "", lines: [{ description: "Consultoría", minor: "10000", vat: "client", quantity, unitPrice }] } });
  for (const [quantity, price, message] of [
    [{ value: "0" }, "100", "Строка 1: количество больше нуля."],
    [{ value: "-2" }, "50", "Строка 1: количество — положительное число, не больше трёх знаков после запятой (введено «-2»)."],
    [{ value: "1.2345" }, "100", "Строка 1: количество — положительное число, не больше трёх знаков после запятой (введено «1.2345»)."],
    [{ value: "1" }, "-100", "Строка 1: цена за единицу — число не меньше нуля, не больше четырёх знаков после запятой (введено «-100»)."],
    [{ value: "1" }, "100.00001", "Строка 1: цена за единицу — число не меньше нуля, не больше четырёх знаков после запятой (введено «100.00001»)."],
    [{ value: "1", unit: "horas de consultoría técnica" }, "100", "Строка 1: единица количества — не длиннее 20 знаков (введено 28)."],
    [{ value: "1000000000" }, "0.0001", "Строка 1: количество — не больше 999999999,999."],
  ] as const) await assert.rejects(draft(quantity, price), { message }, message);
});

test("малый срез 11: отказ не повторяет длинное значение — до 40 знаков и многоточие, 40 знаков — целиком", () => {
  const line = (value: string, unitPrice: string) => ({ minor: "10000", quantity: { value }, unitPrice });
  const head = "Строка 1: количество — положительное число, не больше трёх знаков после запятой (введено «";
  // Was: the value of 2 000 signs echoed whole.
  assert.equal(quantityRefusal(line(`1.${"5".repeat(1998)}`, "100"), 0, "EUR"),
    `${head}1.55555555555555555555555555555555555555…»).`);
  assert.equal(quantityRefusal(line(`1.${"5".repeat(38)}`, "100"), 0, "EUR"),
    `${head}1.55555555555555555555555555555555555555»).`);
  assert.equal(quantityRefusal(line("1", `-${"9".repeat(1999)}`), 0, "EUR"),
    "Строка 1: цена за единицу — число не меньше нуля, не больше четырёх знаков после запятой (введено «-999999999999999999999999999999999999999…»).");
});
