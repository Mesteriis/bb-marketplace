// Small slice 7, item 9 (legal review l1-5, finding 2): a bare number without a dot («1 Objeto», «2 PRECIO») after a line
// without end punctuation opened no clause, and the following ones were lost in a chain. The reviewer's literals; the
// wrapped references «п.⏎5.1» and «within⏎2 Business Days» stay no headings (tests/contract-review/quotes.test.ts, review 4).
// Synthetic texts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClause, clauseSections } from "../../src/core/contract-review/text.ts";

const ids = (text: string) => clauseSections(text).sections.map(row => row.id);

test("голый номер-заголовок после строки без точки открывает пункт; нумерация не теряется каскадом (литералы проверяющего)", () => {
  // Was: [].
  assert.deepEqual(ids("CONTRATO DE SERVICIOS\nREUNIDOS las partes.\nCLÁUSULAS\n1 Objeto del contrato\nEl prestador hará el trabajo.\n2 Precio\n"
    + "El cliente paga mil euros al mes.\n3 Duración\nUn año."), ["1", "2", "3"]);
  // Was: ["1"].
  const upper = "1 OBJETO\nEl prestador hará el trabajo descrito en el Anexo I\n2 PRECIO\nEl cliente paga mil euros al mes\n3 DURACIÓN\nUn año";
  assert.deepEqual(ids(upper), ["1", "2", "3"]);
  assert.equal(checkClause(upper, "2", "El cliente paga mil euros al mes"), "ok");
  // Unchanged by the slice.
  assert.deepEqual(ids("1. Objeto\n1.1 El prestador realizará los servicios del Anexo I\n1.2 El cliente pagará mil euros al mes\n2. Duración\n2.1 Un año desde la firma"),
    ["1", "1.1", "1.2", "2", "2.1"]);
  assert.deepEqual(ids("1. Предмет\nИсполнитель оказывает услуги по приложению 1\n2. Цена\nЗаказчик платит тысячу рублей\n3. Срок\nОдин год"), ["1", "2", "3"]);
  assert.deepEqual(ids("Article 1 Scope\nThe supplier provides the services in Schedule 1\nArticle 2 Fees\nThe client pays one thousand euros\nArticle 3 Term\nOne year"),
    ["1", "2", "3"]);
});

test("перенос «within⏎2 Business Days» по-прежнему не заголовок", () => {
  const en = ["AGREEMENT", "1. Services", "1.1 Contractor shall deliver the services described in the Statement of Work within",
    "2 Business Days of each request made by the Client in writing.", "2. Fees", "2.1 Client shall pay the fees within thirty days of the invoice."].join("\n");
  assert.deepEqual(ids(en), ["1", "1.1", "2", "2.1"]);
});

// Review of small slice 7, finding 3: a short wrap without a full stop after a preposition («…within⏎2 Business Days of
// each request made by the Client») opened clause 2 and gave a quote of 1.1 a false «ok» under «2». A line after a
// preposition, an article, a conjunction or a comma goes on with the sentence: no heading.
test("перенос после предлога «within⏎2 Business Days …» без точки — не пункт: цитата 1.1 под «2» не «ok»", () => {
  const wrap = (previous: string, next: string) => ["AGREEMENT", "1. Services", previous, next, "2. Fees", "2.1 Client shall pay the fees within thirty days of the invoice."].join("\n");
  const en = wrap("1.1 Contractor shall deliver the services described in the Statement of Work within", "2 Business Days of each request made by the Client");
  // Was: ["1", "1.1", "2", "2", "2.1"] and «ok» under «2».
  assert.deepEqual(ids(en), ["1", "1.1", "2", "2.1"]);
  assert.deepEqual(["2", "1.1"].map(clause => checkClause(en, clause, "Business Days of each request made by the Client")), ["elsewhere", "ok"]);
  const es = wrap("1.1 El proveedor prestará los servicios en un plazo de", "2 Días hábiles desde cada solicitud del Cliente");
  assert.deepEqual(ids(es), ["1", "1.1", "2", "2.1"]);
  const comma = wrap("1.1 The Supplier shall answer each request, and in any case,", "2 Copies of each report shall be sent to the Client");
  assert.deepEqual(ids(comma), ["1", "1.1", "2", "2.1"]);
});
