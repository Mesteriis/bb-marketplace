// K3a through the plugin's RPC on a synthetic autónomo: the state of the periods from the freezes Ledger keeps and the
// guard's findings; reading writes nothing (tests/k2b/read-only.test.ts covers periods.view and periods.check). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K3a: без заморозок — 2026 открыт, сверка периодов чиста", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const view = await stand.call("periods.view");
  assert.deepEqual([view.today, view.years.map((row: any) => [row.year, row.state])], ["2026-12-05", [[2026, "open"]]]);
  assert.deepEqual(await stand.call("periods.check"), { ok: true, findings: [] });
});

test("K3a: 303 IV 2026 записана владельцем без декларации в архиве — квартал «filed», его месяцы «filed»; находка стража с названием квартала", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  const view = await stand.call("periods.view");
  const q4 = view.years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 4);
  assert.deepEqual([q4.state, q4.months.map((row: any) => row.state), q4.frozen], ["filed", ["filed", "filed", "filed"],
    [{ kind: "filing", label: "Модель 303: подача записана", on: "2027-01-20" },
      // K3 tails: the quarter's issued invoice (F3).
      { kind: "invoices", label: "Счета выставлены: 1 — номер, строки и стороны не правятся; исправление — новым документом", on: "2026-12-05" }]]);
  assert.deepEqual(await stand.call("periods.check"), { ok: false, findings: [{ period: "IV квартал 2026",
    text: "Подача 303 за IV квартал 2026 записана, а декларации в архиве AEAT нет: дата закрытия (выпуск исправлений, правила) её не видит." }] });
});

test("K3a: 130 IV 2026 в архиве AEAT — строки вычетов зафиксированы, квартал «filed»; покупка после подачи — «изменено после заморозки» со ссылкой", async t => {
  const stand = await settlementStand(t, [], "2026-10-05T10:00:00Z");
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-11-20", minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-9" });
  const view = await stand.call("periods.view");
  const q4 = view.years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 4);
  assert.equal(q4.state, "filed");
  // K3d-6b, decision 4: what the declaration fixed, in its own line (no purchase in the quarter yet: no rows, no income).
  assert.deepEqual(q4.frozen.map((row: any) => row.label), ["Модель 130: строки вычетов зафиксированы", "Модель 130 в архиве AEAT",
    "Модель 130 из архива AEAT: состав зафиксирован при загрузке декларации — вычеты IRPF: строк 0 — 0,00 €; доход квартала (IRPF): строк 0 — 0,00 €. Сверьте с поданной формой."]);
  assert.deepEqual(q4.changed, [{ kind: "after_filing", text: "После подачи 130 за IV квартал 2026: Synthtools SL — 200,00 €", document: "late" }]);
  assert.deepEqual((await stand.call("periods.check")).findings, []);
});
