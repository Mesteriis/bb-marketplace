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
    // The section's quotes are of the training contract, not of this text.
    input.lifecycle.termination.clauses = [];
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

test("проверка 3: буквенные подпункты «а) б)»/«a) b)» принадлежат родителю; «30 Días» в переносе — не пункт (литералы зонда)", () => {
  const es = ["CONTRATO", "CLÁUSULA PRIMERA. Objeto.", "El PROFESIONAL prestará servicios de desarrollo para el CLIENTE.",
    "CLÁUSULA QUINTA. Penalizaciones.", "Serán penalizaciones:", "a) Por cada día de retraso se abonará el medio por ciento del importe.",
    "b) Por incumplimiento grave se abonará el diez por ciento del precio.", "CLÁUSULA SEXTA. Jurisdicción.", "Juzgados y tribunales de Madrid capital."].join("\n");
  assert.equal(checkClause(es, "CLÁUSULA QUINTA", "Por cada día de retraso se abonará el medio"), "ok");
  assert.equal(checkClause(es, "Quinta, a)", "Por cada día de retraso se abonará el medio"), "ok");
  assert.equal(checkClause(es, "5", "Por incumplimiento grave se abonará el diez"), "ok");
  assert.equal(checkClause(es, "CLÁUSULA SEXTA", "Por cada día de retraso se abonará el medio"), "elsewhere");
  const ru = ["ДОГОВОР", "Статья 1. Предмет", "1.1. Исполнитель оказывает услуги по разработке программного обеспечения.",
    "Статья 5. Ответственность", "5.1. Исполнитель отвечает за:", "а) просрочку оказания услуг свыше десяти рабочих дней;", "б) разглашение конфиденциальной информации третьим лицам.",
    "5.2. Неустойка составляет 0,1 % за каждый день просрочки.", "Статья 6. Срок", "6.1. Договор действует один год с даты подписания."].join("\n");
  for (const clause of ["Статья 5", "5.1", "п. 5.1 «б»"]) assert.equal(checkClause(ru, clause, "разглашение конфиденциальной информации третьим лицам"), "ok", clause);
  assert.equal(checkClause(ru, "5.2", "Неустойка составляет 0,1 % за каждый день"), "ok");
  assert.equal(checkClause(ru, "Статья 6", "Неустойка составляет 0,1 % за каждый день"), "elsewhere");
  assert.equal(checkClause(ru, "6.1", "разглашение конфиденциальной информации третьим лицам"), "elsewhere");
  const wrapped = ["CLÁUSULA PRIMERA. Pago.", "1.1 El pago se realizará en un plazo máximo de", "30 Días naturales desde la recepción de la factura conforme a la ley.",
    "CLÁUSULA SEGUNDA. Duración.", "2.1 El contrato durará un año desde la firma de ambas partes."].join("\n");
  assert.equal(checkClause(wrapped, "1.1", "Días naturales desde la recepción de la factura"), "ok");
  assert.equal(checkClause(wrapped, "CLÁUSULA PRIMERA", "Días naturales desde la recepción de la factura"), "ok");
});

test("проверка 3: свойство — фрагмент ≥ 20 знаков из пункта N принимается с N и любым предком, с чужим пунктом — нет", () => {
  let state = 20261206;
  const next = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
  const ordinals = ["PRIMERA", "SEGUNDA", "TERCERA", "CUARTA", "QUINTA", "SEXTA", "SÉPTIMA", "OCTAVA"];
  const lettersRu = ["а", "б", "в", "г"];
  const lettersEs = ["a", "b", "c", "d"];
  /** Random words: any window of 30 characters of a line is found in that line only. */
  const words = (count: number) => Array.from({ length: count }, () => Array.from({ length: 4 + Math.floor(next() * 5) },
    () => "abcdefghijklmnoprstuvz"[Math.floor(next() * 22)]).join("")).join(" ");
  for (let round = 0; round < 80; round++) {
    const style = Math.floor(next() * 3);
    const lines: string[] = [];
    const facts: { line: string; ids: string[]; top: number }[] = [];
    const tops = 2 + Math.floor(next() * 4);
    for (let top = 1; top <= tops; top++) {
      lines.push(style === 0 ? `Статья ${top}. Раздел номер ${top}` : style === 1 ? `CLÁUSULA ${ordinals[top - 1]}. Materia ${top}.` : `${top}. Section ${top}`);
      const subs = Math.floor(next() * 3);
      for (let sub = 1; sub <= subs; sub++) {
        const text = `${top}.${sub}. ${words(8)}.`;
        lines.push(text);
        facts.push({ line: text.slice(text.indexOf(" ") + 1), ids: [`${top}.${sub}`, String(top)], top });
        const letters = Math.floor(next() * 3);
        for (let letter = 0; letter < letters; letter++) {
          const mark = style === 0 ? lettersRu[letter] : lettersEs[letter];
          const item = `${mark}) ${words(7)};`;
          lines.push(item);
          facts.push({ line: item.slice(3), ids: [`п. ${top}.${sub} «${mark}»`, `${top}.${sub}`, String(top)], top });
        }
      }
      if (!subs) {
        const text = words(8);
        lines.push(text);
        facts.push({ line: text, ids: [String(top)], top });
      }
    }
    const text = lines.join("\n");
    for (const fact of facts) {
      const start = Math.floor(next() * Math.max(1, fact.line.length - 30));
      const quote = fact.line.slice(start, start + 30).trim();
      for (const id of fact.ids) assert.equal(checkClause(text, id, quote), "ok", `${id} ← «${quote}»\n${text}`);
      const other = fact.top === tops ? 1 : fact.top + 1;
      assert.equal(checkClause(text, String(other), quote), "elsewhere", `${other} ← «${quote}»\n${text}`);
    }
  }
});

// Review 4 of L1 — the reviewer's literals (review-probes-4/clauses4.ts), verbatim.
const ru4 = ["ДОГОВОР", "Статья 1. Предмет", "1.1. Исполнитель оказывает услуги по разработке программного обеспечения.",
  "Статья 5. Ответственность", "5.1. Исполнитель отвечает за:", "а) просрочку оказания услуг свыше десяти рабочих дней;", "б) разглашение конфиденциальной информации третьим лицам.",
  "5.2. Неустойка составляет 0,1 % за каждый день просрочки.", "Статья 6. Срок", "6.1. Договор действует один год с даты подписания.",
  "6.2. Договор может быть расторгнут:", "а) по соглашению сторон в письменной форме;", "б) в одностороннем порядке с уведомлением за месяц."].join("\n");

test("проверка 4: пункт одной буквой — однозначный подпункт ok, неоднозначный «номер не подтверждён», не not_found", () => {
  // «б)» is in 5.1 and in 6.2: ambiguous — the quote lies in one of them.
  assert.equal(checkClause(ru4, "б)", "разглашение конфиденциальной информации третьим лицам"), "unconfirmed");
  assert.equal(checkClause(ru4, "подпункт «б»", "разглашение конфиденциальной информации третьим лицам"), "unconfirmed");
  assert.equal(checkClause(ru4, "б)", "Исполнитель оказывает услуги по разработке программного обеспечения"), "elsewhere");
  assert.equal(checkClause(ru4, "5.1 б)", "разглашение конфиденциальной информации третьим лицам"), "ok");
  assert.equal(checkClause(ru4, "6.2 б)", "разглашение конфиденциальной информации третьим лицам"), "elsewhere");
  // One «в)» only: unambiguous — ok.
  const one = ru4.replace("б) разглашение", "в) разглашение");
  assert.equal(checkClause(one, "в)", "разглашение конфиденциальной информации третьим лицам"), "ok");
  assert.equal(checkClause(one, "подпункт «в»", "разглашение конфиденциальной информации третьим лицам"), "ok");
});

test("проверка 4: «a)/b)» в приложении без номера не приклеиваются к последнему пункту", () => {
  const tail = ["CONTRATO", "CLÁUSULA PRIMERA. Objeto.", "El PROFESIONAL prestará servicios de desarrollo para el CLIENTE.",
    "CLÁUSULA SEGUNDA. Precio.", "El precio total asciende a cuarenta y ocho mil euros anuales.",
    "ANEXO", "Documentación entregable:", "a) manual de usuario completo en formato electrónico;", "b) código fuente con su licencia de uso."].join("\n");
  assert.equal(checkClause(tail, "CLÁUSULA SEGUNDA", "código fuente con su licencia de uso"), "elsewhere");
  assert.equal(checkClause(tail, "CLÁUSULA SEGUNDA", "El precio total asciende a cuarenta y ocho mil euros"), "ok");
  assert.equal(checkClause(tail, "Anexo", "código fuente con su licencia de uso"), "ok");
});

test("проверка 4: перенос «п.⏎5.1. настоящего» и «2 Business Days» — не заголовки пунктов", () => {
  const ref = ["ДОГОВОР", "1. Предмет", "1.1. Исполнитель оказывает услуги по разработке программного обеспечения.", "5. Ответственность",
    "5.1. Неустойка составляет 0,1 % за каждый день просрочки.", "7. Расторжение", "7.1. Заказчик вправе расторгнуть договор в случае, указанном в п.",
    "5.1. настоящего договора, письменно уведомив исполнителя за тридцать дней.", "8. Прочее", "8.1. Споры решаются в суде по месту нахождения истца."].join("\n");
  assert.equal(checkClause(ref, "7.1", "письменно уведомив исполнителя за тридцать дней"), "ok");
  assert.equal(checkClause(ref, "5.1", "письменно уведомив исполнителя за тридцать дней"), "elsewhere");
  const en = ["AGREEMENT", "1. Services", "1.1 Contractor shall deliver the services described in the Statement of Work within",
    "2 Business Days of each request made by the Client in writing.", "2. Fees", "2.1 Client shall pay the fees within thirty days of the invoice."].join("\n");
  assert.equal(checkClause(en, "1.1", "Business Days of each request made by the Client"), "ok");
  assert.equal(checkClause(en, "2", "Business Days of each request made by the Client"), "elsewhere");
  // A clause after a finished sentence still opens, with a lower-case word too.
  const lower = ["ДОГОВОР", "1. Предмет", "1.1. исполнитель оказывает услуги по разработке программного обеспечения.",
    "1.2. заказчик принимает и оплачивает услуги в течение десяти дней."].join("\n");
  assert.equal(checkClause(lower, "1.2", "заказчик принимает и оплачивает услуги"), "ok");
  assert.equal(checkClause(lower, "1.1", "заказчик принимает и оплачивает услуги"), "elsewhere");
});
