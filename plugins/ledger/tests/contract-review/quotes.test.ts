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

test("проверка 2: «CLÁUSULA PRIMERA…» распознаются; «CLÁUSULA QUINTA», «QUINTA», «Cláusula 5», «5» при подпункте 5.1 — не отклоняются", () => {
  const es = ["CONTRATO", "CLÁUSULA PRIMERA. Objeto.", "1.1 El PROFESIONAL prestará servicios de desarrollo de software para el cliente.", "CLÁUSULA SEGUNDA. Precio.",
    "2.1 El precio total asciende a cuarenta y ocho mil euros anuales.", "CLÁUSULA QUINTA. Penalizaciones.", "5.1 Por cada día de retraso se abonará el medio por ciento del importe."].join("\n");
  const quote = "Por cada día de retraso se abonará el medio";
  for (const clause of ["CLÁUSULA QUINTA", "Cláusula quinta", "QUINTA", "5", "5.1", "Cláusula 5"]) assert.equal(checkClause(es, clause, quote), "ok", clause);
  assert.equal(checkClause(es, "SEGUNDA", quote), "elsewhere");
  // Only sub-clauses (no heading «5» at all): «5» stands for its sub-clauses.
  const subs = ["1.1 El PROFESIONAL prestará servicios de desarrollo de software.", "2.1 El precio total asciende a cuarenta y ocho mil euros.",
    "5.1 Por cada día de retraso se abonará el medio por ciento del importe."].join("\n");
  assert.equal(checkClause(subs, "5", quote), "ok");
  assert.equal(checkClause(subs, "2", quote), "elsewhere");
  // Headings with no sub-clauses: «CLÁUSULA PRIMERA.- OBJETO».
  const flat = ["CLÁUSULA PRIMERA.- OBJETO", "El objeto es el desarrollo de software para el cliente.", "CLÁUSULA QUINTA.- PENALIZACIONES",
    "Por cada día de retraso se abonará el medio por ciento del importe."].join("\n");
  assert.equal(checkClause(flat, "QUINTA", quote), "ok");
  assert.equal(checkClause(flat, "PRIMERA", quote), "elsewhere");
  // «Статья 5», «Article 5», «Section 5», roman and letter numbering.
  const ru = ["Статья 1. Предмет", "Исполнитель оказывает услуги по разработке программ.", "Статья 5. Ответственность", "За каждый день просрочки платится пеня в размере процента."].join("\n");
  assert.equal(checkClause(ru, "Статья 5", "За каждый день просрочки платится пеня"), "ok");
  assert.equal(checkClause(ru, "5", "За каждый день просрочки платится пеня"), "ok");
  const en = ["Article 1 Services", "The Contractor provides software development services.", "Section 5 Liability", "Liability is capped at the fees of one month."].join("\n");
  assert.equal(checkClause(en, "Article 5", "Liability is capped at the fees"), "ok");
  assert.equal(checkClause(en, "Section 1", "Liability is capped at the fees"), "elsewhere");
  const roman = ["I. Objeto", "El objeto es el desarrollo de software.", "V. Penalizaciones", "Por cada día de retraso se abonará el medio por ciento."].join("\n");
  assert.equal(checkClause(roman, "V", quote), "ok");
  assert.equal(checkClause(roman, "5", quote), "ok");
  const letters = ["a) El objeto es el desarrollo de software para el cliente.", "b) Por cada día de retraso se abonará el medio por ciento."].join("\n");
  assert.equal(checkClause(letters, "b)", quote), "ok");
  assert.equal(checkClause(letters, "a)", quote), "elsewhere");
});
