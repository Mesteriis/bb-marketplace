// The protocol's export after review 2: a clause the code could not tie to the quote carries «*» and the footnote
// «номер пункта указан моделью, сверьте» (screen, PDF, XLSX); the PDF has page numbers that never glue to a label.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { memoPdf, memoXlsx, protocolPdf, protocolXlsx } from "../../src/adapters/bb/contract-review/export.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { protocolItems, unconfirmedNote } from "../../src/core/contract-review/protocol.ts";

const header = { reference: "Д-c1", ownerName: "Учебное дело", counterpartyName: "Учебный клиент", date: "2026-12-06", ownerRole: "provider" as const,
  counterpartyRole: "заказчик" };
const rows = Array.from({ length: 30 }, (_, index) => ({ number: index + 1, clause: index === 1 ? "3.2" : `${index + 1}.1`, clauseUnconfirmed: index === 1,
  counterparty: "The Contractor shall indemnify the Client against any and all claims without limitation. ".repeat(3),
  proposed: "Liability is capped at the fees of one month, DNI 12345678Z kept as written.", reason: "Неограниченная ответственность несоразмерна." }));

test("протокол: пометка неподтверждённого номера в элементе протокола", () => {
  const items = protocolItems({ summary: "", parties: { items: [], law: "", court: "" }, terms: [], risks: [], missing: [], questions: { counterparty: [], advisor: [] },
    norms: [], disagreements: [{ id: "item-1", clause: "3.2", quote: "q", proposed: "p", proposedRu: "r", reason: "x", clauseUnconfirmed: true }] }, [], {});
  assert.equal(items[0].clauseUnconfirmed, true);
  assert.equal(unconfirmedNote, "* номер пункта указан моделью, сверьте");
});

test("XLSX: «*» у пункта и сноска под таблицей", () => {
  const sheet = readZip(protocolXlsx(header, rows)).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  assert.ok(sheet.includes(">3.2*<"));
  assert.ok(sheet.includes("* номер пункта указан моделью, сверьте"));
  assert.equal(sheet.includes(">1.1*<"), false);
});

test("PDF: номера страниц «стр. N из M», сноска, колонтитул не склеивается с меткой", async () => {
  const lines = await pdfLines(protocolPdf(header, rows));
  const pages = lines.filter(line => /^стр\. \d+ из \d+$/u.test(line));
  assert.ok(pages.length >= 2, JSON.stringify(pages));
  assert.equal(pages.at(-1), `стр. ${pages.length} из ${pages.length}`);
  assert.ok(lines.some(line => line.includes("номер пункта указан моделью, сверьте")));
  assert.ok(lines.some(line => /^2 3\.2\*/u.test(line)), "звёздочка у пункта");
  assert.equal(lines.some(line => /\]стр\.|\]ágina/u.test(line)), false);
});

// The section «Расторжение, продление, изменение условий» goes into its own file — the owner's memo (PDF and XLSX), never
// into the protocol the parties sign (the coordinator's decision of 07.12.2026): the protocol carries no line of the section
// and no verdict of the reviewer.
const lifecycleOf = async () => {
  const { readAssessmentArguments, screenAssessment } = await import("../../src/core/contract-review/intake.ts");
  const { honestAssessment, servicesText } = await import("./fixtures.ts");
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  return screenAssessment(read.ok ? read.value : (null as never), servicesText).assessment.lifecycle!;
};
const verdicts = { "lifecycle-termination": { itemId: "lifecycle-termination", verdict: "inaccurate" as const, note: "Не хватает формы уведомления." } };
/** Lines of the section and of the verdicts that must never reach the protocol's file. */
const sectionLines = ["Как расторгнуть", "Как продлить", "Как изменить условия", "Договор описывает", "Договор молчит", "Срок уведомления",
  "Чего не хватает", "Проверяющий", "Не хватает формы уведомления", "The Client may terminate this Agreement", "Указать срок и порядок продления",
  "Для вас", "памятк", "Памятк"];

test("протокол PDF и XLSX: ни одной строки раздела lifecycle и ни одного вердикта проверяющего; в XLSX один лист", async () => {
  const zip = readZip(protocolXlsx(header, rows));
  const sheet = zip.get("xl/worksheets/sheet1.xml")!.toString("utf8");
  assert.equal(zip.has("xl/worksheets/sheet2.xml"), false);
  const pdf = (await pdfLines(protocolPdf(header, rows))).join("\n");
  for (const line of sectionLines) {
    assert.equal(sheet.includes(line), false, `XLSX: ${line}`);
    assert.equal(pdf.includes(line), false, `PDF: ${line}`);
  }
});

test("памятка XLSX: лист «Памятка» с тремя частями и вердиктом; старая оценка — «раздела нет»", async () => {
  const zip = readZip(memoXlsx(header, { section: await lifecycleOf(), verdicts }));
  assert.match(zip.get("xl/workbook.xml")!.toString("utf8"), /name="Памятка"/u);
  const sheet = zip.get("xl/worksheets/sheet1.xml")!.toString("utf8");
  for (const value of ["Памятка к договору Д-c1", "Оценка модели, не юридическое заключение", "Раздел", "Как расторгнуть", "Договор описывает",
    "Срок уведомления", "90 дн. — клиент — без уведомления; вы — за 90 дней", "Пункт 6.1", "The Client may terminate this Agreement at any time without notice.",
    "Основание: Без причины", "Как продлить", "Договор молчит", "Чего не хватает: Нет срока действия", "Указать срок и порядок продления",
    "Как изменить условия", "Проверяющий", "неточно — Не хватает формы уведомления.", "вердикта нет"]) assert.ok(sheet.includes(value), value);
  const old = readZip(memoXlsx(header, { section: null, verdicts: {} })).get("xl/worksheets/sheet1.xml")!.toString("utf8");
  assert.ok(old.includes("в этой оценке нет — оцените договор заново"));
});

test("памятка PDF: заголовок, три части с цитатами, без подписей сторон", async () => {
  const lines = await pdfLines(memoPdf(header, { section: await lifecycleOf(), verdicts }));
  assert.equal(lines[0], "Памятка: расторжение, продление, изменение условий");
  for (const value of ["КАК РАСТОРГНУТЬ", "КАК ПРОДЛИТЬ", "КАК ИЗМЕНИТЬ УСЛОВИЯ", "Пункт 6.1 The Client may terminate this Agreement at any time",
    "Проверяющий неточно — Не хватает формы уведомления."]) assert.ok(lines.some(line => line.includes(value)), value);
  assert.ok(lines.some(line => line.includes("Оценка модели, не юридическое заключение")));
  assert.equal(lines.some(line => /ПОДПИСИ|____/u.test(line)), false);
});
