// Old tails of the tax audit, item 1 after review 1 of move 1 (the lists a filed purchase is held by). LIVA art. 99.Tres:
// the input IVA is deducted once; a filed self-assessment changes only by a complementaria or a rectification (LGT art.
// 122). An invoice of 1 000 € + 210 € IVA dated 31.03.2026, received 04.04.2026. Through the plugin's RPC; synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor ?? null;
const expense = (id: string, date: string, receivedOn: string | null) => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other",
  date, minor: "121000", currency: "EUR", basis: "Licencia (sintética)",
  vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", ...receivedOn ? { receivedOn } : {} } });

async function stand(t: TestContext, now: string, date = "2026-03-31", receivedOn: string | null = "2026-04-04") {
  const s = await settlementStand(t, [], now);
  await s.call("expenses.create", { clientId: null, expense: expense("tool", date, receivedOn) });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  const quarter = async (q: number) => {
    const view = await s.call("spainTax.quarter", { year: 2026, quarter: q });
    return { quota29: box(view, "29"), rows: view.rows.filter((row: any) => row.kind === "purchase").map((row: any) => row.id) };
  };
  const update = (date: string, received: string | null) =>
    s.call("expenses.update", { projectId: "_general", expenseId: "tool", expense: expense("tool", date, received) });
  return { ...s, quarter, update };
}

test("хвост 1: поданы 303 I, II и III, счёт в списке II — дата получения перенесена на 05.10: II и III прежние, IV — 0", async t => {
  const s = await stand(t, "2026-10-25T10:00:00Z");
  await recordFiling(s.call, "303", 2026, 1, "2026-04-20");
  await recordFiling(s.call, "303", 2026, 2, "2026-07-08");
  await recordFiling(s.call, "303", 2026, 3, "2026-10-15");
  const third = await s.quarter(3);
  await s.update("2026-03-31", "2026-10-05");
  assert.deepEqual(await s.quarter(2), { quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(3), third);
  assert.deepEqual(await s.quarter(4), { quota29: "0", rows: [] });
});

test("хвост 1: счёт 10.05, получен 12.05, в поданном 303 II; I не подан — дата счёта перенесена назад на 20.03 без даты получения: вычет во II, в I — 0", async t => {
  const s = await stand(t, "2026-07-10T10:00:00Z", "2026-05-10", "2026-05-12");
  await recordFiling(s.call, "303", 2026, 2, "2026-07-08");
  await s.update("2026-03-20", null);
  assert.deepEqual(await s.quarter(2), { quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(1), { quota29: "0", rows: [] });
});

// A rectificativa in Ledger only adds the documents the filed list lacked (filed-periods.ts, `filedAmendment`): one that
// takes a purchase out cannot be recorded — a purchase the filed list lacks goes to a later quarter (art. 99.Tres), not to a
// rectificativa («подавать нечего»). Here the rectificativa adds a sale of the II quarter; the purchase stays in the II.
test("хвост 1: rectificativa 303 II добавила продажу — покупка остаётся во II после переноса даты получения, вычет не теряется и не двоится", async t => {
  const s = await stand(t, "2026-07-20T10:00:00Z");
  await recordFiling(s.call, "303", 2026, 2, "2026-07-08");
  // An imported sale of June the filed form lacked (the archive of an earlier tool, as in periods/close-quarter.test.ts).
  await s.call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
  await s.call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  (s.bb.storage.database() as any).prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 1, '2026-06', 'EUR', '100000', x'00', 'h', x'00', 'p')").run();
  const plan = await s.call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 2 });
  await s.call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 2, filedOn: "2026-07-15", resultMinor: plan.quotaMinor, confirmation: plan.token });
  await s.update("2026-03-31", "2026-07-12");
  assert.deepEqual(await s.quarter(2), { quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(3), { quota29: "0", rows: [] });
});

test("хвост 1: предварительный список 303 II (декларация в архиве AEAT, подача не записана) держит счёт — дата получения перенесена на 08.07: III — 0", async t => {
  const s = await stand(t, "2026-07-20T10:00:00Z");
  const add = (input: object) => s.call("taxArchive.add", input);
  await add({ kind: "period", id: "per-2t", taxpayerId: "biz", year: 2026, code: "2T" });
  await add({ kind: "document", id: "doc-2", periodId: "per-2t", name: "303.pdf", contentType: "application/pdf", issuedOn: "2026-07-08",
    contentBase64: Buffer.from("%PDF-303").toString("base64") });
  await add({ kind: "declaration", id: "dec-2", periodId: "per-2t", documentId: "doc-2", model: "303", formVersion: "2026", filingYear: 2026, filingDueOn: null,
    directDebitDueOn: null, deadlineSource: null });
  const second = await s.quarter(2);
  assert.deepEqual(second, { quota29: "21000", rows: ["tool"] });
  await s.update("2026-03-31", "2026-07-08");
  assert.deepEqual(await s.quarter(2), second);
  assert.deepEqual(await s.quarter(3), { quota29: "0", rows: [] });
});
