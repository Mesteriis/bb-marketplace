// Review 1 of the quick actions, point 4: the file names inside the package's ZIP never come from the model's text — a
// language like «English (UK)» gives a plain name and the ZIP is written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { packageFile } from "../../src/adapters/bb/contract-actions/export.ts";
import { honestPackage } from "./fixtures.ts";

const header = { reference: "Д-c1", ownerName: "Учебное дело", counterpartyName: "Учебный клиент" };
function stored(language: string) {
  const { requestId: _requestId, ...body } = honestPackage("00000000-0000-4000-8000-000000000001");
  return { id: "00000000-0000-4000-8000-000000000002", runId: "00000000-0000-4000-8000-000000000003", contractId: "c1",
    assessmentId: "00000000-0000-4000-8000-000000000004", kind: "terminate" as const, version: 1, createdAt: "2026-12-06T10:00:00.000Z", model: "m",
    form: { kind: "terminate" as const, date: "2027-03-31", ground: "without_cause" as const, comment: "" },
    deadlines: { lastSendDay: "2026-12-31", earliestDate: "2027-03-06", compliant: true, notes: [] }, invoiceDraft: null,
    body: { ...body, document: { ...body.document, language }, checklist: body.checklist.map((row, index) => ({ ...row, id: `step-${index + 1}` })),
      consequences: body.consequences.map((row, index) => ({ ...row, id: `consequence-${index + 1}` })) } };
}

test("ZIP: язык «English (UK)» не входит в имя — файлы document.docx/pdf; код языка «es» — входит", () => {
  const odd = packageFile(header, stored("English (UK)"), [], "zip");
  assert.equal(odd.name, "termination-c1-v1.zip");
  assert.deepEqual([...readZip(odd.bytes).keys()].sort(), ["document.docx", "document.pdf", "package-ru.docx", "package-ru.pdf"]);
  assert.deepEqual([...readZip(packageFile(header, stored("es"), [], "zip").bytes).keys()].sort(),
    ["document-es.docx", "document-es.pdf", "package-ru.docx", "package-ru.pdf"]);
  assert.deepEqual([...readZip(packageFile(header, stored("../../x"), [], "zip").bytes).keys()].sort(),
    ["document.docx", "document.pdf", "package-ru.docx", "package-ru.pdf"]);
});
