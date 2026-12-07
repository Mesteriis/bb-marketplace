// The protocol's export after review 2: a clause the code could not tie to the quote carries «*» and the footnote
// «номер пункта указан моделью, сверьте» (screen, PDF, XLSX); the PDF has page numbers that never glue to a label.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { protocolPdf, protocolXlsx } from "../../src/adapters/bb/contract-review/export.ts";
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

// The section «Расторжение, продление, изменение условий» in the export: its own sheet of the XLSX and its own block of
// the PDF after the signatures, marked as the owner's note (the protocol itself is what the parties sign).
const lifecycleOf = async () => {
  const { readAssessmentArguments, screenAssessment } = await import("../../src/core/contract-review/intake.ts");
  const { honestAssessment, servicesText } = await import("./fixtures.ts");
  const read = readAssessmentArguments(honestAssessment("00000000-0000-4000-8000-000000000001"));
  return screenAssessment(read.ok ? read.value : (null as never), servicesText).assessment.lifecycle!;
};
const verdicts = { "lifecycle-termination": { itemId: "lifecycle-termination", verdict: "inaccurate" as const, note: "Не хватает формы уведомления." } };

test("XLSX: раздел — отдельный лист «Расторжение и продление» со строками всех трёх частей и вердиктом", async () => {
  const zip = readZip(protocolXlsx(header, rows, { section: await lifecycleOf(), verdicts }));
  const workbook = zip.get("xl/workbook.xml")!.toString("utf8");
  assert.match(workbook, /name="Расторжение и продление"/u);
  const sheet = zip.get("xl/worksheets/sheet2.xml")!.toString("utf8");
  for (const value of ["Раздел", "Как расторгнуть", "Договор описывает", "Срок уведомления", "90 дн. — клиент — без уведомления; вы — за 90 дней",
    "Пункт 6.1", "The Client may terminate this Agreement at any time without notice.", "Основание: Без причины", "Как продлить", "Договор молчит",
    "Чего не хватает: Нет срока действия", "Указать срок и порядок продления", "Как изменить условия",
    "Проверяющий", "неточно — Не хватает формы уведомления.", "вердикта нет"]) assert.ok(sheet.includes(value), value);
  // The protocol's own sheet stays as it was.
  assert.equal(zip.get("xl/worksheets/sheet1.xml")!.toString("utf8").includes("Как расторгнуть"), false);
});

test("PDF: раздел — отдельный блок после подписей, с пометкой «для вас, не часть протокола»", async () => {
  const lines = await pdfLines(protocolPdf(header, rows, { section: await lifecycleOf(), verdicts }));
  // Section titles print in capitals.
  const signatures = lines.findIndex(line => line === "ПОДПИСИ");
  const own = lines.findIndex(line => line === "ДЛЯ ВАС, НЕ ЧАСТЬ ПРОТОКОЛА");
  assert.ok(signatures > 0 && own > signatures, `${signatures} ${own}`);
  assert.ok(lines[own + 1].startsWith("Как расторгнуть, продлить и изменить условия договора — оценка модели"), lines[own + 1]);
  // The protocol's file carries no «не юридическое заключение» (review 1), the owner's block included.
  assert.equal(/юридическ/iu.test(lines.join("\n")), false);
  for (const value of ["КАК РАСТОРГНУТЬ", "КАК ПРОДЛИТЬ", "КАК ИЗМЕНИТЬ УСЛОВИЯ", "Пункт 6.1 The Client may terminate this Agreement at any time"]) {
    assert.ok(lines.slice(own).some(line => line.includes(value)), value);
  }
});

test("старая оценка без раздела: в выгрузке сказано «раздела нет — оцените заново»", async () => {
  const sheet = readZip(protocolXlsx(header, rows, { section: null, verdicts: {} })).get("xl/worksheets/sheet2.xml")!.toString("utf8");
  assert.ok(sheet.includes("в этой оценке нет — оцените договор заново"));
});
