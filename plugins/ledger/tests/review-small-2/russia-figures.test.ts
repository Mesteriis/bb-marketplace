// Small slice 2, item 1 (owner's decision of 06.12.2026: income from Russia is not shown in the Spanish calculations): only
// texts and where the reference block stands change; every figure of every Spanish calculation stays byte for byte as in
// 914ec73d. The stand is the reviewer's t6 scenario (sales and payments, expenses, filings, a provisional 303) plus the
// owner's Russian income of 2026, with «Учитывать в расчётах» off and on. The figures — every number and every *Minor/*Bps
// value with its path — were captured with 914ec73d's code (LEDGER_BASE=<copy> LEDGER_GOLDEN_WRITE=1 writes them). Small slice 4
// replaced two reads that refused and compared nothing (`workspace.overview`, `taxPlanning.calendar` with `{ year }`) and
// captured again with 914ec73d's code: every earlier entry the same, 16 added by the new reads.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { setup as setupHere } from "../server/fixture.ts";

const base = process.env.LEDGER_BASE;
const setup = base ? (await import(`${base}/tests/server/fixture.ts`)).setup as typeof setupHere : setupHere;
const golden = new URL("./fixtures/figures-914ec73d.json", import.meta.url);
const sepa = { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" };
const tax = (id: string, date: string, amount: string) => `${id},${date},-${amount},EUR,Pago de impuestos · Nrc. 0000${id.toUpperCase().padEnd(4, "X")}1111`;

/** Every number of a view with its path: figures only, never texts. */
function figures(value: unknown, path = "", out: Record<string, string | number> = {}) {
  if (Array.isArray(value)) value.forEach((item, i) => figures(item, `${path}/${i}`, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && /(Minor|Bps)$/u.test(key)) out[`${path}/${key}`] = item;
    else figures(item, `${path}/${key}`, out);
  } else if (typeof value === "number") out[path] = value;
  return out;
}

async function scenario(t: any, now: string, includeForeign: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  const token = await host.unlock();
  const call = async (method: string, input: object = {}) => { try { return await host.rpc(method, { token, ...input }); } catch (e: any) { return { error: e.code ?? "error" }; } };
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const db = host.bb.storage.database();
  const es: any = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"], requisites: sepa });
  const invoices: [number, string][] = [[1, "2026-03"], [2, "2026-06"], [3, "2026-09"], [4, "2026-11"]];
  const content = ["id,date,amount,currency,description", ...invoices.map(([n, m]) => `in${n},${m}-10,1210.00,EUR,Transferencia Cliente Síntesis`),
    tax("a1", "2026-04-20", "208.50"), tax("a2", "2026-07-20", "210.00"), tax("a3", "2026-10-19", "210.00"),
    "m1,2026-11-05,-121.00,EUR,SYNTHMIND IRELAND LTD"].join("\n") + "\n";
  const preview: any = await call("accounts.previewImport", { id: es.id, format: "csv", content });
  await call("accounts.applyImport", { id: es.id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: es.id, id: "m1" }], sphere: "business" });
  await call("spainTax.classify", { key: "synthmind", place: "eu", country: "IE", vatNumber: "IE9999999X" });
  for (const [n, m] of invoices) {
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', '100000', x'00', 'h', x'00', 'p')").run(n, m);
    db.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, 'arch', 2026, ?, '121000', '0', 'x', '{}')").run(es.id, `in${n}`, n);
  }
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "gest-9", supplier: "Asesoría Síntesis S.L.", category: "accountant", date: "2026-09-02",
    minor: "12100", currency: "EUR", basis: "Factura", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } });
  await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "gest-9", regime: "es_vat", supplierName: "Asesoría Síntesis S.L.", country: "ES", vatNumber: null, reference: "AS-9" });
  // The owner's Russian income of 2026 (no payslips), and the switch of the year.
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", review: "needs_review",
    foreign: { incomeMinor: "3600000", taxMinor: "468000", source: "Учебные суммы стенда" } });
  if (includeForeign) await call("irpf.saveResidence", { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null },
    source: "Решение стенда", review: "needs_review", includeForeign: true, foreignCredit: "art80" });
  await call("taxArchive.add", { kind: "period", id: "per-2t", taxpayerId: "tp", year: 2026, code: "2T" });
  { const p: any = await call("spainTax.previewFiling", { model: "303", year: 2026, quarter: 2, filedOn: "2026-07-15" });
    if (p?.token) await call("spainTax.recordFiling", { model: "303", year: 2026, quarter: 2, filedOn: "2026-07-15", choices: Object.fromEntries((p.choose ?? []).map((r: any) => [r.key, "in"])), confirmation: p.token }); }
  const res: Record<string, unknown> = {};
  for (const m of ["2026-12", "2027-01", "2027-02"]) res[`budget.month ${m}`] = await call("budget.month", { month: m });
  res["cashflow.view"] = await call("cashflow.view");
  res["forecast.view"] = await call("forecast.view", {});
  for (const q of [1, 2, 3, 4]) res[`spainTax.quarter ${q}`] = await call("spainTax.quarter", { year: 2026, quarter: q });
  res["spainTax.reconcile"] = await call("spainTax.reconcile", { year: 2026 });
  for (const year of [2026, 2027]) {
    res[`irpf.annual ${year}`] = await call("irpf.annual", { year });
    res[`irpf.deductions ${year}`] = await call("irpf.deductions", { year });
  }
  res["russiaTax.year 2026"] = await call("russiaTax.year", { year: 2026 });
  // The overview (review of small slice 4: `workspace.overview` does not exist and compared nothing): the month's card, the
  // radar and the forecast card.
  res["budget.card 2026-12"] = await call("budget.card", { month: "2026-12" });
  res["radar.summary"] = await call("radar.summary", {});
  res["forecast.card"] = await call("forecast.card", {});
  // The calendar (it got `{ year }` and refused): a planning profile of IVA and a saved forecast of its own taxpayer, made
  // after every read above so that they change none of them; then the calendar and the forecast as saved.
  await call("taxPlanning.saveProfile", { id: "plan-vat", taxpayerId: "plan", startsOn: "2026-01-01", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" }, verification: { checkedOn: "2026-01-02", gestor: "Стенд", reference: "Стенд" } });
  await call("taxPlanning.saveForecast", { id: "plan-q4", taxpayerId: "plan", profileId: "plan-vat", on: "2026-11-01" });
  res["taxPlanning.calendar"] = await call("taxPlanning.calendar", { taxpayerId: "plan", from: "2026-01-01", through: "2027-12-31" });
  res["taxPlanning.getForecast"] = await call("taxPlanning.getForecast", { id: "plan-q4" });
  // A read that refuses compares nothing: none may.
  const refused = Object.entries(res).filter(([, value]) => value && typeof value === "object" && "error" in value).map(([key, value]) => `${key}: ${(value as { error: string }).error}`);
  assert.deepEqual(refused, [], "чтения стража отказали");
  return figures(res);
}

const cases = [["2026-12-06T10:00:00Z", false], ["2026-12-06T10:00:00Z", true], ["2027-02-02T10:00:00Z", false], ["2027-02-02T10:00:00Z", true]] as const;

test("решение 06.12.2026: цифры всех испанских расчётов (и справочного блока России) побайтно как в 914ec73d — переключатель выключен и включён", { timeout: 300_000 }, async t => {
  const got: Record<string, Record<string, string | number>> = {};
  for (const [now, on] of cases) {
    const key = `${now} ${on ? "включён" : "выключен"}`;
    await t.test(key, async step => { got[key] = await scenario(step, now, on); });
  }
  if (base && process.env.LEDGER_GOLDEN_WRITE === "1") {
    writeFileSync(golden, JSON.stringify(got, null, 1) + "\n");
    return;
  }
  const want = JSON.parse(readFileSync(golden, "utf8")) as typeof got;
  // K2b, stage 1 (by cash the IRPF reads the books): every figure as in 914ec73d except the list below, each «was → now».
  // Its one cause: the four MacTower receipts of 1 210,00 against invoices of 1 000,00 the register holds as their debt —
  // 210,00 each is the client's advance (books' specification, §5, defect 1), no income; the rest follows from the income.
  const diff: Record<string, Record<string, [unknown, unknown]>> = {};
  for (const key of Object.keys(want)) for (const path of new Set([...Object.keys(want[key]), ...Object.keys(got[key])])) {
    if (want[key][path] !== got[key][path]) (diff[key] ??= {})[path] = [want[key][path] ?? null, got[key][path] ?? null];
  }
  const changes = JSON.parse(readFileSync(new URL("./fixtures/k2b-changes.json", import.meta.url), "utf8"));
  for (const key of Object.keys(want)) {
    assert.deepEqual(diff[key]?.["/irpf.annual 2026/incomeMinor"], ["484000", "400000"], `${key}: доход 4 840,00 → 4 000,00 (аванс 4 × 210,00)`);
    assert.deepEqual(diff[key], changes[key], key);
  }
  // The stand does count something: the switch changes the main result of 2026 (both versions).
  const result = (key: string) => got[key]["/irpf.annual 2026/resultMinor"];
  assert.notEqual(result("2026-12-06T10:00:00Z включён"), result("2026-12-06T10:00:00Z выключен"));
});
