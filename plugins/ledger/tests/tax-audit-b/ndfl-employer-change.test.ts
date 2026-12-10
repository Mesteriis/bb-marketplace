// Tax audit of 1310a0e3, item 11 (ledger-core-work/tax-audit/audit.md): a change of employer in Russia. January —
// employer A, 1 000 000 ₽, НДФЛ withheld 130 000 ₽; February — employer B, the same; the contracts follow one another
// (A from 01.01.2026, B from 01.02.2026), every payslip is in. НК РФ ст. 224 п. 1, 3.1: 13 % up to 2 400 000 ₽ of the
// year's base — 2 000 000 × 13 % = 260 000 ₽ computed; withheld by the documents 130 000 + 130 000 = 260 000 ₽; nothing
// to pay. Two contracts in one month still need both payslips. Through the plugin's RPC; synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import type { RussiaYearView } from "../../src/core/russia-tax/contract.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { cbrXml } from "../russia-tax/cbr-bank.ts";
import { setup } from "../server/fixture.ts";

const nb = " ";
const names = ["ЯНВАРЬ", "ФЕВРАЛЬ", "МАРТ"];
const short = ["янв.", "февр.", "март"];
/** A synthetic 1C payslip of a month of 2026: 1 000 000 ₽ accrued, 130 000 ₽ НДФЛ, paid on the 5th of the next month. */
const payslip = (month: number) => [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 1${nb}000${nb}000,00 Удержано: 130${nb}000,00`,
  `Оплата по окладу ${short[month - 1]} 2026 1 000 000,00 НДФЛ ${short[month - 1]} 2026 130${nb}000,00`,
  `К выплате: 870${nb}000,00 Выплачено: 870${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от 05.0${month + 1}.26) ${short[month - 1]} 2026 870 000,00`];

export async function stand(t: TestContext, starts: Record<"a" | "b", string>) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-10T10:00:00Z") });
  t.mock.method(globalThis, "fetch", async (url: string) =>
    new Response(cbrXml(/date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(String(url))!.slice(1).join(".")), { status: 200 }));
  const { rpc, unlock, bb } = await setup(t);
  const db = bb.storage.database() as any;
  const token = await unlock();
  const call = <T = any>(method: string, value: object = {}) => rpc(method, { ...value, token }) as Promise<T>;
  await call("registry.add", { kind: "business", id: "business", name: "Учебная организация" });
  for (const key of ["a", "b"] as const) {
    await call("registry.add", { kind: "client", id: `employer-${key}`, businessId: "business", name: `Учебный работодатель ${key.toUpperCase()}` });
    await call("registry.add", { kind: "contract", id: `job-${key}`, clientId: `employer-${key}`, reference: `T-${key}` });
    await call("registry.add", { kind: "contractVersion", id: `job-${key}-v1`, contractId: `job-${key}`, version: 1, startsOn: starts[key], source: "Синтетический трудовой договор" });
    await call("registry.setSettlement", { clientId: `employer-${key}`, contractId: `job-${key}`, contour: "employment", currency: "RUB", accountId: `employment-${key}` });
  }
  const upload = (key: "a" | "b", month: number) => call("registry.employment.upload", { clientId: `employer-${key}`, contractId: `job-${key}`,
    id: `slip-${key}-${month}`, type: "payslip", year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf",
    contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  return { call, upload, db };
}

/** The Spanish residence of 2026 with the foreign salary counted (art. 80 LIRPF credit). */
export const includeForeign = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: 10 }, source: "Синтетика: решение владельца",
  review: "needs_review", includeForeign: true, foreignCredit: "art80" };

test("п. 11: январь — работодатель А, февраль — Б, договоры подряд: исчислено 260 000 ₽, удержано 260 000 ₽, доплата 0, расчёт полный, оба месяца — в испанском расчёте", async t => {
  const { call, upload } = await stand(t, { a: "2026-01-01", b: "2026-02-01" });
  await upload("a", 1);
  await upload("b", 2);
  await call("russiaTax.refreshRates");
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.ndfl.baseMinor, view.ndfl.taxMinor, view.ndfl.withheldMinor, view.ndfl.differenceMinor, view.ndfl.result, view.ndfl.complete],
    ["200000000", "26000000", "26000000", "0", "нет разницы", true]);
  assert.deepEqual(view.ndfl.months.map(row => [row.month, row.state, row.ndflMinor]), [["2026-01", "ok", "13000000"], ["2026-02", "ok", "13000000"]]);
  assert.deepEqual([view.spain.months.map(row => [row.month, row.rubMinor, row.ndflRubMinor]), view.spain.rubMinor, view.spain.complete],
    [[["2026-01", "100000000", "13000000"], ["2026-02", "100000000", "13000000"]], "200000000", true]);
});

test("п. 11: два договора в одном месяце по-прежнему требуют листки обоих — без листка Б за февраль февраль не прочитан, расчёт неполный", async t => {
  const { call, upload } = await stand(t, { a: "2026-01-01", b: "2026-01-01" });
  await upload("a", 1);
  await upload("b", 1);
  await upload("a", 2);
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual(view.ndfl.months.map(row => [row.month, row.state]), [["2026-01", "ok"], ["2026-02", "unrecognized"]]);
  assert.equal(view.ndfl.complete, false);
  await upload("b", 2);
  const full = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([full.ndfl.months.map(row => [row.month, row.state]), full.ndfl.withheldMinor, full.ndfl.complete],
    [[["2026-01", "ok"], ["2026-02", "ok"]], "52000000", true]);
});

test("п. 11: годовой расчёт берёт оба месяца в иностранную зарплату; год, закрытый до правки, отдаёт цифры, с которыми был закрыт", async t => {
  const { call, upload, db } = await stand(t, { a: "2026-01-01", b: "2026-02-01" });
  await upload("a", 1);
  await upload("b", 2);
  await call("russiaTax.refreshRates");
  await call("irpf.saveResidence", includeForeign);
  // 1 000 000 ₽ / 89,8167 = 11 133,7937 → 11 133,79 € a month (the stand's Bank of Russia rate): 22 267,58 € in all, the year complete.
  const live = await call("irpf.annual", { year: 2026 });
  assert.deepEqual([live.foreign.incomeMinor, live.foreign.complete], ["2226758", true]);
  // The year closed with 1310a0e3: its estimate as that build counted it (fixtures/annual-2026-1310a0e3.json — both months
  // out of the foreign salary). A closed year is never counted again.
  const before = JSON.parse(readFileSync(new URL("./fixtures/annual-2026-1310a0e3.json", import.meta.url), "utf8"));
  db.prepare("INSERT INTO ledger_irpf_closed_years (year, body, at) VALUES (?, ?, ?)").run(2026, JSON.stringify({ year: 2026, at: "2027-01-15T10:00:00.000Z",
    reason: "closed", rules: "2026-12", inputs: { family: null, settings: defaultSettings(2026), residence: null }, view: before }), "2027-01-15T10:00:00.000Z");
  const closed = await call("irpf.annual", { year: 2026 });
  assert.deepEqual([closed.sourceReason, closed.resultMinor, closed.incomeMinor, closed.foreign], ["closed", before.resultMinor, before.incomeMinor, before.foreign]);
  assert.deepEqual([closed.foreign.incomeMinor, closed.foreign.complete], ["0", false]);
});
