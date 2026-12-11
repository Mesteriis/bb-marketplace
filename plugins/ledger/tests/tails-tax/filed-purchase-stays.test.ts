// Old tails of the tax audit, item 1 (review-b of the tax audit: «двойной вычет IVA после подачи 303 более позднего
// квартала»). A purchase a filed 303 listed stays in that quarter whatever its dates become afterwards: the input IVA is
// deducted once (LIVA art. 99.Tres: «en la declaración-liquidación relativa al período de liquidación en que su titular
// haya soportado las cuotas deducibles o en las de los sucesivos»), and a filed self-assessment is changed only by a
// complementaria or a rectification, never recounted (LGT art. 122; RGAT art. 126). An invoice of 1 000 € + 210 € IVA
// dated 31.03.2026, received 04.04.2026, filed in the II quarter's 303. Through the plugin's RPC; synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor ?? null;
const expense = (date: string, receivedOn: string | null) => ({ projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
  date, minor: "121000", currency: "EUR", basis: "Licencia (sintética)",
  vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", ...receivedOn ? { receivedOn } : {} } });

async function filedInSecond(t: TestContext, fileFirst: boolean) {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await s.call("expenses.create", { clientId: null, expense: expense("2026-03-31", "2026-04-04") });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  if (fileFirst) await recordFiling(s.call, "303", 2026, 1, "2026-04-20");
  await recordFiling(s.call, "303", 2026, 2, "2026-07-08");
  const quarter = async (q: number) => {
    const view = await s.call("spainTax.quarter", { year: 2026, quarter: q });
    return { base28: box(view, "28"), quota29: box(view, "29"), rows: view.rows.filter((row: any) => row.kind === "purchase").map((row: any) => row.id) };
  };
  const update = (date: string, receivedOn: string | null) =>
    s.call("expenses.update", { projectId: "_general", expenseId: "tool", expense: expense(date, receivedOn) });
  assert.deepEqual(await quarter(2), { base28: "100000", quota29: "21000", rows: ["tool"] });
  return { ...s, quarter, update };
}

test("хвост 1: дата получения перенесена с 04.04 на 08.07 после подачи 303 II — вычет остаётся во II квартале, III — 0", async t => {
  const s = await filedInSecond(t, true);
  await s.update("2026-03-31", "2026-07-08");
  assert.deepEqual(await s.quarter(2), { base28: "100000", quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(3), { base28: "0", quota29: "0", rows: [] });
});

test("хвост 1: дата счёта перенесена с 31.03 на 05.07 после подачи 303 II — вычет остаётся во II квартале, III — 0", async t => {
  const s = await filedInSecond(t, true);
  await s.update("2026-07-05", null);
  assert.deepEqual(await s.quarter(2), { base28: "100000", quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(3), { base28: "0", quota29: "0", rows: [] });
});

test("хвост 1: I квартал не подан, 303 II со счётом подан, дата получения снята — вычет остаётся во II, в I — 0", async t => {
  const s = await filedInSecond(t, false);
  await s.update("2026-03-31", null);
  assert.deepEqual(await s.quarter(2), { base28: "100000", quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(1), { base28: "0", quota29: "0", rows: [] });
});

test("хвост 1: I квартал подан без счёта, дата получения снята — как прежде, вычет во II квартале (первый поданный, где он перечислен)", async t => {
  const s = await filedInSecond(t, true);
  await s.update("2026-03-31", null);
  assert.deepEqual(await s.quarter(2), { base28: "100000", quota29: "21000", rows: ["tool"] });
  assert.deepEqual(await s.quarter(1), { base28: "0", quota29: "0", rows: [] });
});
