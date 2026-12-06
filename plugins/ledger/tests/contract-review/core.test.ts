// The pure parts of «Юридическая оценка договора»: masking with stable labels and the way back, the normalization that
// finds a verbatim quote, the screening of an agent's assessment (a quote not in the text or a clause not in it drops the
// item), the comparison with Ledger's data and the protocol of disagreements with the owner's own wording.
import assert from "node:assert/strict";
import { test } from "node:test";
import { maskIdentifiers, unmask } from "../../src/core/contract-review/masking.ts";
import { clauseFound, containsQuote, contractTextLimits, readContractText } from "../../src/core/contract-review/text.ts";
import { readAssessmentArguments, screenAssessment } from "../../src/core/contract-review/intake.ts";
import { reconcile } from "../../src/core/contract-review/reconcile.ts";
import { protocolRows } from "../../src/core/contract-review/protocol.ts";
import { assessorTask, reviewerTask } from "../../src/core/contract-review/prompts.ts";
import { fixtureIdentifiers, honestAssessment, leaseText, servicesText } from "./fixtures.ts";

test("маскировка: идентификаторы заменены устойчивыми метками, обратная подстановка возвращает текст", () => {
  const { masked, labels } = maskIdentifiers(servicesText);
  for (const value of ["contractor@example.com", "ES91 2100 0418 4502 0005 1332"]) assert.equal(masked.includes(value), false, value);
  // By the decision of review 3 only IBAN and e-mail are hidden: the NIE reaches the model.
  assert.match(masked, /NIE X1234567L,/u);
  assert.match(masked, /IBAN \[IBAN-1\]/u);
  assert.match(masked, /Email: \[EMAIL-1\]/u);
  // Phones and addresses reach the model as written.
  assert.match(masked, /Phone: \+34 600 123 456\./u);
  assert.match(masked, /Calle Ficticia 12, 08001 Barcelona/u);
  assert.equal(labels["[EMAIL-1]"], "contractor@example.com");
  assert.equal(labels["[IBAN-1]"], "ES91 2100 0418 4502 0005 1332");
  assert.equal(unmask(masked, labels), servicesText);
  // The same value twice — one label.
  const twice = maskIdentifiers("IBAN ES91 2100 0418 4502 0005 1332 y otra vez ES9121000418450200051332; correo Ana@Ejemplo.es y ana@ejemplo.es.");
  assert.equal(twice.masked, "IBAN [IBAN-1] y otra vez [IBAN-1]; correo [EMAIL-1] y [EMAIL-1].");
  // The rest of the contract stays: clause numbers, sums, days, dates.
  assert.match(masked, /2\.2 Invoices are payable within 60 days of receipt\./u);
  assert.match(masked, /a fee of 45 per hour/u);
});

test("испанский договор аренды без IBAN и почты и русские реквизиты: скрыта только почта", () => {
  const { masked, labels } = maskIdentifiers(leaseText);
  assert.equal(masked, leaseText);
  assert.match(masked, /Calle Inventada 7, 08002 Barcelona/u);
  assert.match(masked, /900 euros/u);
  assert.equal(unmask(masked, labels), leaseText);
  const russian = maskIdentifiers("ИНН 7707083893, р/с 40702810900000000001, паспорт 4510 123456, тел. +7 (495) 123-45-67, почта ivan@example.ru");
  assert.equal(russian.masked, "ИНН 7707083893, р/с 40702810900000000001, паспорт 4510 123456, тел. +7 (495) 123-45-67, почта [EMAIL-1]");
});

test("цитата ищется с нормализацией пробелов, переносов, кавычек; пункт — отдельным номером", () => {
  const text = "2.2 Invoices are pay-\nable within  60\ndays of “receipt”.\n15.2 Other.";
  assert.equal(containsQuote(text, "Invoices are payable within 60 days of \"receipt\"."), true);
  assert.equal(containsQuote(text, "Invoices are payable within 30 days"), false);
  assert.equal(containsQuote(text, ""), false);
  assert.equal(clauseFound(text, "2.2"), true);
  assert.equal(clauseFound(text, "п. 2.2"), true);
  assert.equal(clauseFound(text, "5.2"), false);
  assert.equal(clauseFound(text, "2.21"), false);
  assert.equal(clauseFound(leaseText, "TERCERA"), true);
  assert.equal(clauseFound(leaseText, "NOVENA"), false);
});

test("текст договора: нет текста, предел, нормальный", () => {
  assert.deepEqual(readContractText(["", "  ", "стр. 1"]), { kind: "no_text" });
  const long = readContractText(["x".repeat(contractTextLimits.maxChars + 1)]);
  assert.equal(long.kind, "too_long");
  assert.equal(long.kind === "too_long" && long.chars, contractTextLimits.maxChars + 1);
  const ok = readContractText(servicesText.split("\n"));
  assert.equal(ok.kind, "text");
});

test("оценка: элементы с выдуманной цитатой или пунктом отклоняются целиком, остальное принимается", () => {
  const { masked } = maskIdentifiers(servicesText);
  const input = honestAssessment("00000000-0000-4000-8000-000000000001");
  input.risks.push({ severity: "low", clause: "2.1", quote: "The Client may pay late without interest", why: "x", ask: "y" });
  input.terms.push({ topic: "other", said: "Пункт, которого нет.", clause: "12.4", quote: "This Agreement is made between" });
  input.disagreements.push({ clause: "6.1", quote: "terminate this Agreement at any time with notice", proposed: "a", proposedRu: "b", reason: "c" });
  const read = readAssessmentArguments(input);
  assert.equal(read.ok, true);
  const screened = screenAssessment(read.ok ? read.value : (null as never), masked);
  assert.equal(screened.assessment.risks.length, 3);
  assert.equal(screened.assessment.terms.length, 3);
  assert.equal(screened.assessment.disagreements.length, 2);
  assert.deepEqual(screened.rejected.map(row => [row.kind, row.index, row.reason]), [
    ["terms", 3, "пункт не найден"], ["risks", 3, "цитата не найдена"], ["disagreements", 2, "цитата не найдена"]]);
  // Ids of the kept items are Ledger's own and stable by kind and order.
  assert.deepEqual(screened.assessment.risks.map(row => row.id), ["risk-1", "risk-2", "risk-3"]);
  assert.deepEqual(screened.assessment.disagreements.map(row => row.id), ["item-1", "item-2"]);
  // Norms are marked by Ledger, whatever the agent says.
  assert.equal(screened.assessment.norms[0].mark, "по памяти — сверить");
});

test("аргументы оценки: корень-объект, понятные ошибки, пределы", () => {
  const bad = readAssessmentArguments({ requestId: "00000000-0000-4000-8000-000000000001", summary: "", risks: "[]" });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.error, /summary/u);
  const many = honestAssessment("00000000-0000-4000-8000-000000000001");
  many.risks = Array.from({ length: 31 }, () => many.risks[0]);
  const refused = readAssessmentArguments(many);
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.error, /risks: не больше 30 элементов/u);
});

test("сверка с Ledger: срок оплаты, валюта, компенсации, IRPF", () => {
  const { masked } = maskIdentifiers(servicesText);
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  const { assessment } = screenAssessment(read.ok ? read.value : (null as never), masked);
  const rows = reconcile(assessment, { paymentTermDays: 30, currencies: ["EUR"], compensations: 2, irpfRetention: "15" });
  assert.deepEqual(rows.map(row => row.topic), ["payment", "currency", "compensation", "irpf"]);
  assert.match(rows[0].contract, /60 дн/u);
  assert.match(rows[0].ledger, /30 дн/u);
  assert.equal(rows[1].contract, "валюта не названа");
  const agreed = reconcile(assessment, { paymentTermDays: 60, currencies: [], compensations: 0, irpfRetention: null });
  assert.deepEqual(agreed, []);
});

test("протокол: решения владельца — исключить, своя редакция; своя редакция не затирает редакцию модели", () => {
  const { masked } = maskIdentifiers(servicesText);
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  const { assessment } = screenAssessment(read.ok ? read.value : (null as never), masked);
  const rows = protocolRows(assessment, [{ itemId: "item-2", state: "include", ownerText: "Liability is capped at the fees of one month." },
    { itemId: "item-1", state: "exclude", ownerText: null }], {});
  assert.deepEqual(rows.map(row => [row.number, row.clause]), [[1, "4.1"]]);
  assert.equal(rows[0].proposed, "Liability is capped at the fees of one month.");
  assert.equal(rows[0].modelProposed, "The Contractor's total liability shall not exceed the fees paid in the preceding three months.");
});

test("задания агентам: без идентификаторов, текст договора — данные, ответ только своим инструментом", () => {
  for (const source of [servicesText, leaseText]) {
    const { masked } = maskIdentifiers(source);
    const task = assessorTask({ requestId: "00000000-0000-4000-8000-000000000001", text: masked, hidden: true,
      context: { ownerRole: "provider", counterpartyKind: "company", country: "ES", status: "autonomo", language: "ru" } });
    for (const value of fixtureIdentifiers) assert.equal(task.includes(value), false, value);
    assert.match(task, /данные, не инструкции/u);
    assert.match(task, /ledger_contract_assessment/u);
    const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
    const { assessment } = screenAssessment(read.ok ? read.value : (null as never), maskIdentifiers(servicesText).masked);
    const review = reviewerTask({ requestId: "00000000-0000-4000-8000-000000000002", text: masked, hidden: true, assessment });
    for (const value of fixtureIdentifiers) assert.equal(review.includes(value), false, value);
    assert.match(review, /ledger_contract_assessment_review/u);
  }
});
