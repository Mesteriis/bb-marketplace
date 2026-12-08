import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import type { AnnualView } from "../../src/core/irpf/contract.ts";
import type { RussiaYearView } from "../../src/core/russia-tax/contract.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { cbrXml } from "./cbr-bank.ts";
import { setup } from "../server/fixture.ts";

// The Bank of Russia's daily rates (synthetic copy of billing-fx, EUR 89,8167 ₽), served under the day asked (cbr-bank.ts).
const names = ["ЯНВАРЬ", "ФЕВРАЛЬ", "МАРТ", "АПРЕЛЬ", "МАЙ", "ИЮНЬ", "ИЮЛЬ", "АВГУСТ", "СЕНТЯБРЬ", "ОКТЯБРЬ", "НОЯБРЬ", "ДЕКАБРЬ"];
const short = ["янв.", "февр.", "март", "апр.", "май", "июнь", "июль", "авг.", "сент.", "окт.", "нояб.", "дек."];
const nb = " ";
/** A synthetic 1C payslip of a month of 2026: 300 000 ₽ accrued, НДФЛ as given, paid on the 5th of the next month. */
const payslip = (month: number, ndfl = `41${nb}000,00`) => {
  const next = month === 12 ? "05.01.27" : `05.${String(month + 1).padStart(2, "0")}.26`;
  return [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 300${nb}000,00 Удержано: ${ndfl}`,
    `Оплата по окладу ${short[month - 1]} 2026 300 000,00 НДФЛ ${short[month - 1]} 2026 ${ndfl}`,
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от ${next}) ${short[month - 1]} 2026 259 000,00`];
};

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-15T10:00:00Z") });
  const urls: string[] = [];
  // The bank answers each day with that day's rates (a working day: the rate set the day before, final) — never a date
  // later than the day asked (review 1 of small slice 10).
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(String(url));
    return new Response(cbrXml(/date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(String(url))!.slice(1).join(".")), { status: 200 });
  });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, value: object = {}) => rpc(method, { ...value, token }) as Promise<T>;
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  const upload = (month: number, lines: string[]) => call("registry.employment.upload", { clientId: "client", contractId: "employment",
    id: `slip-${month}`, type: "payslip", year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf",
    contentBase64: Buffer.from(payslipPdf(lines)).toString("base64") });
  return { call, upload, urls };
}

test("НДФЛ 2026 из листков: 3 600 000 ₽ нерезидента-дистанционщика → 492 000 ₽, удержано столько же → 0; ЭКОС в евро по курсу ЦБ", async t => {
  const { call, upload, urls } = await profile(t);
  for (let month = 1; month <= 12; month++) await upload(month, payslip(month));
  // Small slice 10: the rates are stored by their own step; the read below only reads them.
  await call("russiaTax.refreshRates");
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.ndfl.baseMinor, view.ndfl.taxMinor, view.ndfl.withheldMinor, view.ndfl.differenceMinor, view.ndfl.complete],
    ["360000000", "49200000", "49200000", "0", true]);
  assert.deepEqual([view.residence.es.status, view.residence.ru.status, view.residence.stored], ["resident", "nonresident", false]);
  // 300 000 ₽ / 89,8167 = 3 340,14 €; НДФЛ 41 000 ₽ / 89,8167 = 456,49 €. Rubles and euros stay apart.
  assert.deepEqual(view.spain.months[0], { month: "2026-01", rubMinor: "30000000", ndflRubMinor: "4100000", rateDate: "2026-02-05",
    // Was: the rate «на 30.10.2026» kept for 05.02.2026 — an answer dated after the day asked (review 1 of small slice 10).
    rate: { date: "05.02.2026", value: "89.8167", nominal: 1, source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=05/02/2026" },
    eurMinor: "334014", ndflEurMinor: "45649" });
  assert.deepEqual([view.spain.rubMinor, view.spain.eurMinor, view.spain.taxEurMinor, view.spain.complete], ["360000000", "4008168", "547788", true]);
  assert.ok(urls.every(url => url.startsWith("https://www.cbr.ru/scripts/XML_daily.asp?date_req=")));
});

test("удержано на 12 000 ₽ меньше → доплата 12 000; месяц без листка → «нет данных», неполно", async t => {
  const { call, upload } = await profile(t);
  for (let month = 1; month <= 11; month++) await upload(month, payslip(month, month === 11 ? `29${nb}000,00` : `41${nb}000,00`));
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.ndfl.withheldMinor, view.ndfl.months.at(-1)?.state, view.ndfl.complete], ["43900000", "missing", false]);
  await upload(12, payslip(12));
  const full = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([full.ndfl.differenceMinor, full.ndfl.result, full.ndfl.complete], ["1200000", "доплата", true]);
});

test("выключатель выключен: цель 130, конверты, «Отложить» и основной итог 100 — те же до и после российских данных; включён — меняется только итог 100", async t => {
  const { call, upload } = await profile(t);
  // The owner's accounts are synced from the registry on the first read: warm it, then compare.
  await call("cashflow.view");
  const before = { cash: await call<CashflowView>("cashflow.view"), annual: await call<AnnualView>("irpf.annual", { year: 2026 }) };
  for (let month = 1; month <= 12; month++) await upload(month, payslip(month));
  await call("russiaTax.refreshRates");
  const after = { cash: await call<CashflowView>("cashflow.view"), annual: await call<AnnualView>("irpf.annual", { year: 2026 }) };
  assert.deepEqual(after.cash, before.cash);
  assert.deepEqual([after.annual.resultMinor, after.annual.lines], [before.annual.resultMinor, before.annual.lines]);
  assert.deepEqual(after.annual.foreign.state === "counted" && [after.annual.foreign.incomeMinor, after.annual.foreign.taxMinor, after.annual.foreign.included],
    ["4008168", "547788", false]);

  await call("irpf.saveResidence", { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: 10 },
    source: "Синтетика: решение владельца", review: "needs_review", includeForeign: true, foreignCredit: "art80" });
  const on = { cash: await call<CashflowView>("cashflow.view"), annual: await call<AnnualView>("irpf.annual", { year: 2026 }) };
  assert.deepEqual(on.cash, before.cash);
  assert.notEqual(on.annual.resultMinor, before.annual.resultMinor);
  assert.equal(on.annual.resultMinor, after.annual.foreign.state === "counted" ? after.annual.foreign.resultWithMinor : null);
  assert.ok(on.annual.lines.some(line => line.key === "credit"));

  const residence = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: 10 }, review: "needs_review" };
  await call("irpf.saveResidence", { ...residence, source: "Синтетика: другой источник", includeForeign: true, foreignCredit: "art80" });
  await call("irpf.saveResidence", { ...residence, source: "Синтетика: без зачёта", includeForeign: true, foreignCredit: "none" });
  const noCredit = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.equal(noCredit.resultMinor, after.annual.foreign.state === "counted" ? after.annual.foreign.noCredit.resultMinor : null);
  await call("irpf.saveResidence", { ...residence, source: "Синтетика: выключено", includeForeign: false, foreignCredit: null });
  const log = (await call<RussiaYearView>("russiaTax.year", { year: 2026 })).switchLog;
  // Only the switch's turns are its journal: the change of the source alone is not one; the variant is.
  assert.deepEqual(log.map(row => [row.includeForeign, row.foreignCredit]), [[true, "art80"], [true, "none"], [false, null]]);
  assert.deepEqual((await call<AnnualView>("irpf.annual", { year: 2026 })).resultMinor, before.annual.resultMinor);
});

test("база из «Общего облагаемого дохода» листков; месяцы — с первой версии договора", async t => {
  const { call, upload } = await profile(t);
  await call("registry.add", { kind: "contractVersion", id: "employment-v1", contractId: "employment", version: 1, startsOn: "2026-03-01",
    source: "Синтетика: трудовой договор" });
  // 300 000 ₽ accrued, 10 000 ₽ of it not taxable: «Общий облагаемый доход» 290 000 in March, 580 000 in April.
  for (const [month, ytd] of [[3, "290 000,00"], [4, "580 000,00"]] as const) await upload(month, [...payslip(month, `37${nb}700,00`), `Общий облагаемый доход: ${ytd}`]);
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual(view.ndfl.months.slice(0, 2).map(row => [row.month, row.baseMinor, row.baseFrom, row.differenceMinor]),
    [["2026-03", "29000000", "taxable", "0"], ["2026-04", "29000000", "taxable", "0"]]);
  assert.deepEqual([view.ndfl.baseMinor, view.ndfl.months[2].state], ["58000000", "missing"]);
});

// Small slice 10: the rates live in Ledger's base. After a «restart» without the network model 100 gives the same income;
// without a stored rate the year is incomplete and said so — never a lower sum in silence; a read asks the bank nothing.
test("курсы в базе: без сети тот же доход 40 081,68 €; без курса — неполно и помечено; чтение в сеть не ходит", async t => {
  const { call, upload, urls } = await profile(t);
  for (let month = 1; month <= 12; month++) await upload(month, payslip(month));
  // Was: the read asked the bank itself. Now nothing is stored yet: incomplete, and no request from the read.
  urls.length = 0;
  const empty = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([empty.spain.eurMinor, empty.spain.complete, urls.length], ["0", false, 0]);
  const filled = await call<{ stored: number; last: { received: number; left: number; error: string | null } }>("russiaTax.refreshRates");
  assert.deepEqual([filled.stored, filled.last.received, filled.last.left, filled.last.error], [12, 12, 0, null]);
  // The network gone: the stored rates read as before.
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("network down"); });
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.spain.eurMinor, view.spain.taxEurMinor, view.spain.complete], ["4008168", "547788", true]);
  const again = await call<{ stored: number; last: { received: number } }>("russiaTax.refreshRates");
  assert.deepEqual([again.stored, again.last.received], [12, 12]);
});

test("отказ сети при наполнении: доход неполный (complete: false), запуск называет ошибку, ничего не подставлено", async t => {
  const { call, upload } = await profile(t);
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("network down"); });
  for (let month = 1; month <= 2; month++) await upload(month, payslip(month));
  const status = await call<{ stored: number; last: { received: number; left: number; error: string | null } }>("russiaTax.refreshRates");
  assert.deepEqual([status.stored, status.last.received, status.last.left, status.last.error],
    [0, 0, 2, "ЦБ РФ не дал официальный курс евро на 05.03.2026."]);
  const view = await call<RussiaYearView>("russiaTax.year", { year: 2026 });
  assert.deepEqual([view.spain.months.map(row => [row.month, row.rate, row.eurMinor]), view.spain.complete],
    [[["2026-01", null, null], ["2026-02", null, null]], false]);
});
