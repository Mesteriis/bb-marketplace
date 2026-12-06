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
