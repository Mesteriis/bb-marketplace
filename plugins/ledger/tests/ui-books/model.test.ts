// K2a: what the «Книги» screen says of an entry — the document, its way to the source, the marks. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookEntry } from "../../src/core/books/model.ts";
import { entryDocument, entryMarks, entrySection } from "../../src/ui/books/model.ts";

const sale: BookEntry = { book: "issued", document: "sale:manual:abc:0", number: "DEAL/2026/1", title: "Синтетический клиент",
  counterparty: { name: "Синтетический клиент", taxId: "DE999999999" }, operationOn: "2026-11-11", period: { year: 2026, quarter: 4 }, currency: "EUR",
  vat: { treatment: "eu_b2b", baseMinor: "100000", rate: null, quotaMinor: "0", deductibleMinor: "0", boxes: ["59"],
    form349: { key: "S", country: "DE", vatNumber: "DE999999999", period: { year: 2026, quarter: 4 }, rectifies: null, complementary: null } },
  irpf: null, seq: 3, recordedOn: "2026-12-21", reverses: null };

test("K2a, экран: документ строки и раздел, где он открывается", () => {
  assert.deepEqual(entryDocument(sale), "Счёт DEAL/2026/1");
  assert.deepEqual(entryDocument({ ...sale, document: "income:acct-1:r1", number: null, title: "Synthetic client payment" }), "Поступление · Synthetic client payment");
  assert.deepEqual(entryDocument({ ...sale, document: "asset:laptop:2026", number: null, title: "Ноутбук" }), "Амортизация · Ноутбук");
  assert.deepEqual([entrySection(sale), entrySection({ ...sale, document: "purchase:tool" }), entrySection({ ...sale, document: "expense:expense:tool" }),
    entrySection({ ...sale, document: "income:a:r1" }), entrySection({ ...sale, document: "asset:x:2026" })], ["invoices", "expenses", "expenses", "bank", "irpf"]);
});

test("K2a, экран: отметки строки — 349, сторно, rectificativa, удержано в 303, вне книги", () => {
  assert.deepEqual(entryMarks(sale), ["349: S · DE DE999999999 · IV квартал 2026"]);
  assert.deepEqual(entryMarks({ ...sale, seq: 7, reverses: 3 }), ["Сторно записи № 3", "349: S · DE DE999999999 · IV квартал 2026"]);
  assert.deepEqual(entryMarks({ ...sale, vat: { ...sale.vat!, form349: undefined, amends: { year: 2026, quarter: 4 } } }), ["Rectificativa за IV квартал 2026"]);
  assert.deepEqual(entryMarks({ ...sale, vat: { ...sale.vat!, held303: true, form349: { ...sale.vat!.form349!, rectifies: { year: 2026, quarter: 3 } } } }),
    ["В 303 удержано до записи подачи", "349: rectificación III квартал 2026 · S · DE DE999999999 · IV квартал 2026"]);
  assert.deepEqual(entryMarks({ ...sale, currency: "RUB", vat: null, outside: "no_rate" }), ["Вне книги: нет курса (RUB)"]);
});
