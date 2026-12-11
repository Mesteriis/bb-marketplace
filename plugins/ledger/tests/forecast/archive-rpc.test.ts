import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ForecastView } from "../../src/core/forecast/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;

async function filed(t: TestContext, now: string) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES",
    purpose: "personal", kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: es });
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay3", periodId: "p3", declarationId: "d3", documentId: "f3", paidOn: "2026-10-20", minor: "281785", reference: "Recibo" },
    { kind: "document", id: "v3", periodId: "p3", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "e3", periodId: "p3", model: "303", formVersion: "2026", documentId: "v3", filingYear: 2026,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "vat3", periodId: "p3", declarationId: "e3", documentId: "v3", paidOn: "2026-10-20", minor: "40000", reference: "Recibo" },
  ]) await call("taxArchive.add", record);
  return call;
}

const estimate = (model: string, quarter: string, year: number, minor: string) =>
  ({ label: `Модель ${model} · ${quarter} квартал ${year} — оценка по прошлым кварталам, ждёт бухгалтера`, minor });

test("прогноз: поданные 130 (2 817,85) и 303 (400,00) за III квартал в архиве AEAT → апрель, июль, октябрь 2027 — оценки по прошлым кварталам", async t => {
  const call = await filed(t, "2026-12-03T10:00:00Z");
  const view = await call<ForecastView>("forecast.view");
  const taxes = (month: string) => view.ES.base.rows.find(row => row.month === month)!;
  for (const [month, quarter] of [["2027-04", "I"], ["2027-07", "II"], ["2027-10", "III"]] as const) {
    assert.deepEqual(taxes(month).sources.taxes, [
      { label: `Модель 130 · ${quarter} квартал 2027 — оценка по прошлым кварталам, ждёт бухгалтера`, minor: "281785" },
      { label: `Модель 303 · ${quarter} квартал 2027 — оценка по прошлым кварталам, ждёт бухгалтера`, minor: "40000" },
    ]);
    assert.equal(taxes(month).taxesMinor, "321785");
  }
  // Russia has no Spanish taxes.
  assert.ok(view.RU.base.rows.every(row => row.taxesMinor === "0" && row.taxesMissing.length === 0));
});

test("после смены года (10.02.2027): поданные 130 прошлого года остаются в оценке июля и октября (апрель — срок текущего квартала, из налоговой цели)", async t => {
  const february = await (await filed(t, "2027-02-10T10:00:00Z"))<ForecastView>("forecast.view");
  for (const [month, quarter] of [["2027-07", "II"], ["2027-10", "III"]] as const) {
    const row = february.ES.base.rows.find(item => item.month === month)!;
    assert.deepEqual(row.sources.taxes, [estimate("130", quarter, 2027, "281785"), estimate("303", quarter, 2027, "40000")]);
    assert.deepEqual(row.taxesMissing, []);
  }
});

test("после смены года (10.05.2027): будущие кварталы — октябрь 2027 и январь 2028 — оцениваются по 130 прошлого года", async t => {
  const may = await (await filed(t, "2027-05-10T10:00:00Z"))<ForecastView>("forecast.view");
  for (const [month, quarter, year] of [["2027-10", "III", 2027], ["2028-01", "IV", 2027]] as const) {
    const row = may.ES.base.rows.find(item => item.month === month)!;
    assert.deepEqual(row.sources.taxes, [estimate("130", quarter, year, "281785"), estimate("303", quarter, year, "40000")]);
  }
});
