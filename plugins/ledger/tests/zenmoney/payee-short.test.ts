// Tails, money 3 (small slice 13, `core/text/payee.ts:37`): a payment word and a two-letter word («Pago Al») name no payee a
// statement could hold whole — «PAGO AL MERCADO CENTRAL» is not alike. A kind word with a number («SUPER 19») still is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { similarDescription } from "../../src/core/zenmoney/match.ts";

test("«Pago Al» и «PAGO AL MERCADO CENTRAL» — не похожи; «SUPER 19» в «SUPER 19 VALENCIA» — похожи", () => {
  assert.equal(similarDescription("Pago Al", "PAGO AL MERCADO CENTRAL"), false);
  assert.equal(similarDescription("Compra En", "COMPRA EN FARMACIA LUNA"), false);
  assert.equal(similarDescription("SUPER 19", "SUPER 19 VALENCIA"), true);
  assert.equal(similarDescription("Bar Sol", "BAR SOL CENTRO"), true);
});
