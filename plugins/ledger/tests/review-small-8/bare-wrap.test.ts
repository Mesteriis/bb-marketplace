// Small slice 8, item 8 (review 2 of small slice 7, finding 4): a wrap with neither a preposition nor a mark
// («…shall answer each request⏎2 Business Days after it is made…») still opened clause 2 and gave a quote of 1.1 a false
// «ok» under «2». A bare-number line that goes on the previous sentence (the previous line ends in a word, not a heading,
// and the number line has no heading shape) opens no clause; in doubt — not «ok». Synthetic texts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClause, clauseSections } from "../../src/core/contract-review/text.ts";

const ids = (text: string) => clauseSections(text).sections.map(row => row.id);
const text = ["AGREEMENT", "1. Services", "1.1 The Supplier shall answer each request", "2 Business Days after it is made by the Client",
  "2. Fees", "2.1 Client shall pay the fees within thirty days of the invoice."].join("\n");

test("перенос «…each request⏎2 Business Days after it is made…» — не пункт; цитата 1.1 под «2» не «ok»", () => {
  // Was: ["1", "1.1", "2", "2", "2.1"], «2» → ok.
  assert.deepEqual(ids(text), ["1", "1.1", "2", "2.1"]);
  assert.deepEqual(["2", "1.1"].map(clause => checkClause(text, clause, "Business Days after it is made by the Client")), ["elsewhere", "ok"]);
});

test("заголовки «1 Objeto», «2 PRECIO» после строки без точки — по-прежнему пункты", () => {
  assert.deepEqual(ids("CONTRATO DE SERVICIOS\nREUNIDOS las partes.\nCLÁUSULAS\n1 Objeto del contrato\nEl prestador hará el trabajo.\n2 Precio\n"
    + "El cliente paga mil euros al mes.\n3 Duración\nUn año."), ["1", "2", "3"]);
  assert.deepEqual(ids("1 OBJETO\nEl prestador hará el trabajo descrito en el Anexo I\n2 PRECIO\nEl cliente paga mil euros al mes\n3 DURACIÓN\nUn año"),
    ["1", "2", "3"]);
});
