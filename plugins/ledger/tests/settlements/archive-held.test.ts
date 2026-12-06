// Review 5 of the K1 audit, 1–2: a correction made in Ledger cannot be dated back. Made after the day of the archive
// document of a quarter whose filing is not recorded, it could not be in the filed form: it goes to its own period at
// once. Only what is really ambiguous is held — and the quarter it will go to, the IVA line (budget, cash flow,
// forecast), the quarter's package and its check name it. Synthetic data; literals of the reviewer (S3/T).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";
import { figures, port, recordFiling, rectify } from "./filing.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function archive(stand: Stand, year: number, quarter: number, model: "303" | "349", documentOn: string | null) {
  const period = `p${year}-${quarter}`;
  const document = `${period}-${randomUUID().slice(0, 8)}`;
  await stand.call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year, code: `${quarter}T` }).catch(() => undefined);
  await stand.call("taxArchive.add", { kind: "document", id: `${document}-doc`, periodId: period, name: `${model}-${quarter}T.pdf`,
    contentType: "application/pdf", contentBase64: "YWJj", issuedOn: documentOn });
  await stand.call("taxArchive.add", { kind: "declaration", id: `${document}-d`, periodId: period, model, formVersion: String(year),
    documentId: `${document}-doc`, filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
}
const pack = (stand: Stand, from: string, until: string) => [...port(stand).readIssued({ projectId: "proj", from, until })]
  .map(row => [row.number, row.taxableBaseMinor, row.vatMinor]);

test("проверка 5, 1–2 (S3/T): 6 400,00 € (IVA Испании), 303 IV в архиве 20.01, подача не записана, исправление −45,32 € 28.01 — сразу в I, в пакете I с базой; IV держит 6 400,00", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await archive(stand, 2026, 4, "303", "2027-01-20");
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-4532");
  const fourth = await figures(stand, 2026, 4);
  const first = await figures(stand, 2027, 1);
  assert.deepEqual([fourth.base, fourth.quota, first.base, first.quota], [640000n, 134400n, -4532n, -952n]);
  const view = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.match(view.afterFiling.note, /Исправления после документа архива — 1, база −45,32\s€, IVA −9,52\s€: в поданной форме их быть не могло — учтены в периоде исправления\./u);
  assert.doesNotMatch(view.afterFiling.note, /не учтено ни в одном периоде/u);
  assert.deepEqual(pack(stand, "2027-01-01", "2027-04-01"), [["DEAL/2027/R/1", "-4532", "-952"]]);
  assert.equal(port(stand).check!({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" }), null);
  // The record changes nothing of it: the correction is after the day on the form, exactly once in I.
  const preview = await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  assert.deepEqual(preview.excluded.map((row: any) => [row.date, row.baseMinor]), [["2027-01-28", "-4532"]]);
  assert.deepEqual([(await figures(stand, 2026, 4)).base, (await figures(stand, 2027, 1)).base], [640000n, -4532n]);
});

test("проверка 5, 1–2: день документа архива неизвестен — исправление удержано, и об этом говорят квартал I, строка IVA прогноза, пакет I и его сверка", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await archive(stand, 2026, 4, "303", null);
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-4532");
  await stand.issue("2027-01-28", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  const first = await stand.call("spainTax.quarter", { year: 2027, quarter: 1 });
  assert.deepEqual([first.rows.map((row: any) => row.baseMinor), first.resultMinor], [["100000"], "21000"]);
  assert.ok(first.issues.includes("Удержано до записи подачи 303 за IV квартал 2026 — 1, база −45,32 €, IVA −9,52 €: если не вошло в поданную форму, "
    + "после записи подачи будет учтено в этом квартале."), first.issues.join("\n"));
  const forecast = JSON.stringify(await stand.call("forecast.view"));
  assert.match(forecast, /Модель 303 · I квартал · без 1 документа, удержанного до записи подачи 303 за IV квартал 2026/u);
  assert.match(forecast, /Модель 303 · IV квартал 2026 · в архиве есть декларация, подача не записана — подтвердите состав/u);
  // The package of I does not carry it with a base of 0: it is left out, and the check says which and why.
  assert.deepEqual(pack(stand, "2027-01-01", "2027-04-01"), [["DEAL/2027/1", "100000", "21000"]]);
  assert.equal(port(stand).check!({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" }),
    "Документ DEAL/2027/R/1 удержан до записи подачи 303 за IV квартал 2026: в пакет не включён — запишите подачу (дата на форме и состав).");
  // Recorded with «не вошло»: it is counted in I once, in the package of I with its base.
  await recordFiling(stand.call, "303", 2026, 4, null, "out");
  assert.deepEqual((await figures(stand, 2027, 1)).base, 95468n);
  assert.deepEqual(pack(stand, "2027-01-01", "2027-04-01"), [["DEAL/2027/1", "100000", "21000"], ["DEAL/2027/R/1", "-4532", "-952"]]);
  assert.equal(port(stand).check!({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" }), null);
});

test("проверка 6, 4: удержанная покупка (чек 15.12 внесён после документа архива 20.01) — подпись в бюджете апреля и в прогнозе, хотя строки IVA I нет (результат 0)", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await archive(stand, 2026, 4, "303", "2027-01-20");
  await stand.travel("2027-01-25");
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-12-15", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-LATE" });
  const note = "IVA 303 · I квартал 2027: без 1 документа, удержанного до записи подачи 303 за IV квартал 2026 — строки к уплате нет; после записи подачи она может появиться.";
  assert.ok((await stand.call("budget.month", { month: "2027-04" })).notes.includes(note));
  assert.ok((await stand.call("forecast.view")).notes.includes(note));
});
