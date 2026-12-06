// Quotes and clauses after review 1 of L1: a quote says something (20+ characters, 4+ words, not just a label) and lies
// inside the clause it names (the text split by its numbering); without a recognizable structure the clause is kept but
// marked «номер не подтверждён», never accepted as «some number somewhere».
import assert from "node:assert/strict";
import { test } from "node:test";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { maskIdentifiers } from "../../src/core/contract-review/masking.ts";
import { checkClause, quoteLongEnough } from "../../src/core/contract-review/text.ts";
import { honestAssessment, leaseText, servicesText } from "./fixtures.ts";

const masked = maskIdentifiers(servicesText).masked;
const screened = (patch: (input: ReturnType<typeof honestAssessment>) => void, text = masked) => {
  const input = honestAssessment("00000000-0000-4000-8000-000000000001");
  patch(input);
  const read = readAssessmentArguments(input);
  assert.equal(read.ok, true);
  return screenAssessment(read.ok ? read.value : (null as never), text);
};

test("цитаты «a», «the», «[NIE-1]» отклоняются как слишком короткие", () => {
  for (const quote of ["a", "the", "[NIE-1]", "[NIE-1] [IBAN-1].", "shall pay the"]) assert.equal(quoteLongEnough(quote), false, quote);
  assert.equal(quoteLongEnough("a fee of 45 per hour"), true);
  const result = screened(input => {
    input.risks = [
      { severity: "low", clause: "2.1", quote: "a", why: "x", ask: "y" },
      { severity: "low", clause: "2.1", quote: "the", why: "x", ask: "y" },
      { severity: "low", clause: "1", quote: "[NIE-1]", why: "x", ask: "y" },
    ];
  });
  assert.deepEqual(result.rejected.map(row => [row.kind, row.index, row.reason]),
    [["risks", 0, "цитата слишком короткая"], ["risks", 1, "цитата слишком короткая"], ["risks", 2, "цитата слишком короткая"]]);
});

test("пункт «1» при цитате из 7.1 — отклонить; цитата в своём пункте и в подпункте — принять", () => {
  assert.equal(checkClause(masked, "1", "governed by the laws of the State of New York"), "elsewhere");
  assert.equal(checkClause(masked, "7.1", "governed by the laws of the State of New York"), "ok");
  assert.equal(checkClause(masked, "7", "governed by the laws of the State of New York"), "ok");
  assert.equal(checkClause(masked, "Governing Law", "governed by the laws of the State of New York"), "ok");
  assert.equal(checkClause(masked, "the", "governed by the laws of the State of New York"), "not_found");
  assert.equal(checkClause(masked, "99", "governed by the laws of the State of New York"), "not_found");
  assert.equal(checkClause(leaseText, "TERCERA", "La renta mensual será de 900 euros"), "ok");
  assert.equal(checkClause(leaseText, "CUARTA", "La renta mensual será de 900 euros"), "elsewhere");
  const result = screened(input => {
    input.terms = [{ topic: "law", said: "Право Нью-Йорка.", clause: "1", quote: "governed by the laws of the State of New York" }];
  });
  assert.deepEqual(result.rejected, [{ kind: "terms", index: 0, reason: "цитата не из этого пункта" }]);
});

test("без распознанной нумерации пункт помечается «номер не подтверждён»", () => {
  const plain = "This agreement says the Contractor shall be paid within sixty days of each invoice and nothing else of note here.";
  assert.equal(checkClause(plain, "3.2", "paid within sixty days of each invoice"), "unconfirmed");
  const result = screened(input => {
    input.terms = [{ topic: "payment", said: "60 дней.", clause: "3.2", quote: "paid within sixty days of each invoice" }];
    input.risks = [];
    input.disagreements = [];
  }, plain);
  assert.deepEqual(result.rejected, []);
  assert.equal(result.assessment.terms[0].clauseUnconfirmed, true);
});

test("перенос строки в PDF посреди пункта: продолжение строки с числом не считается заголовком", () => {
  const wrapped = "1. Fees\n1.1 Invoices are payable within\n60 days of receipt by the Client.\n2. Law\n2.1 Spanish law applies to this agreement.";
  assert.equal(checkClause(wrapped, "1.1", "payable within 60 days of receipt"), "ok");
});
