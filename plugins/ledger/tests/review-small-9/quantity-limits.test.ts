// Small slice 9, item 2 (line-quantity.ts:9): a unit of spaces only and values longer than the schema's limit were refused
// as «Данные не прошли проверку.» — now with their reason, line by line. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

test("единица из пробелов и слишком длинные значения — отказ по причине, а не общий текст", { timeout: 120_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  const draft = (quantity: object, unitPrice: string) => stand.call("invoices.createDraft", { requestId: randomUUID(), fields: { ...stand.scope,
    issuedOn: "2026-12-01", period: null, currency: "EUR", note: "", lines: [{ description: "Consultoría", minor: "10000", vat: "client", quantity, unitPrice }] } });
  const long = "1".repeat(41);
  for (const [quantity, price, message] of [
    // Was: «Данные не прошли проверку.» for each of them.
    [{ value: "1", unit: "   " }, "100", "Строка 1: единица количества пустая — уберите её или впишите («h», «días», «ud.»)."],
    [{ value: long }, "100", "Строка 1: количество — не больше 999999999,999."],
    [{ value: "1" }, long, "Строка 1: цена за единицу — не больше 999999999999,9999."],
    [{ value: `1.${"5".repeat(40)}` }, "100", `Строка 1: количество — положительное число, не больше трёх знаков после запятой (введено «1.${"5".repeat(38)}…»).`],
    [{ value: "1", unit: "u".repeat(201) }, "100", "Строка 1: единица количества — не длиннее 20 знаков (введено 201)."],
  ] as const) await assert.rejects(draft(quantity, price), { message }, message);
});
