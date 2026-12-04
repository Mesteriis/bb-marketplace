import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import type { AnnualView, AssetPreview, DeductionsView } from "../../src/core/irpf/contract.ts";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
const business = { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } };

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id } = await call<{ id: string }>("accounts.create", business);
  const content = ["id,date,amount,currency,description",
    "lap,2026-07-01,-1815.00,EUR,AMAZON BUSINESS EU SARL",
    "s1,2026-10-05,-200.00,EUR,SYNTHCLOUD INC"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: id, id: "lap" }, { account: id, id: "s1" }], sphere: "business" });
  const expense = { projectId: "_general", id: "inv-lap", supplier: "AMAZON BUSINESS EU SARL", category: "equipment", date: "2026-07-01",
    minor: "181500", currency: "EUR", basis: "Portátil (sintético)", vat: { baseMinor: "150000", rate: "21", vatMinor: "31500" } };
  await call("expenses.create", { expense, clientId: null });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "inv-lap", spent: { account: id, operationId: "lap" } });
  return { call, account: id };
}

const fromExpense = { id: null, title: "Ноутбук (синтетика)", group: "information", inServiceOn: "2026-07-01", isNew: true,
  source: { projectId: "_general", expenseId: "inv-lap" }, costMinor: null };

test("irpf: ноутбук Amazon Business — кандидат; перевод в основное средство только кнопкой, с предпросмотром; цель 130 видит амортизацию", async t => {
  const { call } = await stand(t);
  const before = await call<DeductionsView>("irpf.deductions", { year: 2026 });
  assert.deepEqual(before.rows.map(row => [row.id, row.treatment, row.basis, row.irpfMinor, row.assetId, row.candidate !== null]),
    [["inv-lap", "es_vat", "invoice_hint", "150000", null, true], ["s1", "unclassified", "none", "20000", null, false]]);
  assert.deepEqual([before.expensesMinor, before.depreciationMinor], ["170000", "0"]);

  const preview = await call<AssetPreview>("irpf.previewAsset", fromExpense);
  assert.deepEqual([preview.asset.costMinor, preview.expenseMinor, preview.firstYearMinor, preview.differenceMinor, preview.text], ["150000", "150000",
    "19660", "-130340", "расход 2026 −1 500,00 €, амортизация 2026 +196,60 €: вычеты 2026 −1 303,40 €. Остаток 1 303,40 € — в следующие годы."]);
  // The preview writes nothing.
  assert.equal((await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.length, 0);

  const saved = await call<{ asset: { id: string }; changed: boolean }>("irpf.saveAsset", fromExpense);
  assert.deepEqual([saved.asset.id, saved.changed], ["expense:_general:inv-lap", true]);
  assert.equal((await call<{ changed: boolean }>("irpf.saveAsset", fromExpense)).changed, false);
  const after = await call<DeductionsView>("irpf.deductions", { year: 2026 });
  assert.deepEqual(after.rows.map(row => [row.id, row.assetId]), [["inv-lap", "expense:_general:inv-lap"], ["s1", null]]);
  assert.deepEqual([after.expensesMinor, after.depreciationMinor, after.totalMinor], ["20000", "19660", "39660"]);

  const target = (await call<CashflowView>("cashflow.view")).taxTarget;
  // Depreciation to 04.12.2026: 1 500 × 26 % × 157/365 = 167,75.
  assert.deepEqual(target.sources.expenses.rows.map(row => [row.id, row.minor, row.reason]),
    [["s1", "20000", "business"], ["expense:_general:inv-lap", "16775", "asset"]]);
  assert.equal(target.expensesMinor, "36775");

  assert.deepEqual(await call("irpf.removeAsset", { id: saved.asset.id }), { removed: true });
  // The tax target's deductions are cached by data version: a removed asset gives the expense back at once.
  assert.equal((await call<CashflowView>("cashflow.view")).taxTarget.expensesMinor, "170000");
  assert.deepEqual(await call("irpf.removeAsset", { id: saved.asset.id }), { removed: false });
  await assert.rejects(call("irpf.saveAsset", { ...fromExpense, source: { projectId: "_general", expenseId: "missing" } }), { code: "not_found" });
  await assert.rejects(call("irpf.saveAsset", { ...fromExpense, source: null }), { code: "invalid" });
});

test("irpf: решения года и резидентство идемпотентны; ставка вне 19/20 отклоняется; 100 читает резидентство и авансы архива", async t => {
  const { call } = await stand(t);
  assert.deepEqual(await call("irpf.settings", { year: 2027 }),
    { year: 2027, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", stored: false });
  const settings = { year: 2026, advanceRatePercent: null, withholdingMinor: "0", review: "needs_review",
    foreign: { incomeMinor: "2000000", taxMinor: "260000", source: "Синтетика" } };
  assert.deepEqual(await call("irpf.saveSettings", settings), { settings, changed: true });
  assert.deepEqual(await call("irpf.saveSettings", settings), { settings, changed: false });
  await assert.rejects(call("irpf.saveSettings", { ...settings, advanceRatePercent: 21 }), { code: "invalid" });

  const residence = await call<{ rows: { year: number; country: string; stored: boolean }[] }>("irpf.residence");
  assert.deepEqual(residence.rows.map(row => [row.year, row.country, row.stored]), [[2026, "ES", false]]);

  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await add({ kind: "declaration", id: "dec-130", periodId: "per-3t", documentId: "doc-130", model: "130", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await add({ kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130", paidOn: "2026-10-20",
    minor: "281785", reference: "NRC-SYNTH" });
  const annual = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.status, annual.advancesMinor, annual.foreign.state], ["estimated", "281785", "off"]);
  assert.deepEqual(annual.advances.find(row => row.quarter === 3), { quarter: 3, filedMinor: "281785", estimateMinor: "0", note: null });

  const on = { year: 2026, country: "ES", source: "Синтетика: решение владельца", review: "needs_review", includeForeign: true };
  assert.deepEqual(await call("irpf.saveResidence", on), { residence: on, changed: true });
  assert.deepEqual(await call("irpf.saveResidence", on), { residence: on, changed: false });
  const withForeign = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.equal(withForeign.foreign.state, "counted");
  assert.equal(withForeign.resultMinor, annual.resultMinor);
  await call("irpf.saveResidence", { ...on, country: "RU", includeForeign: false });
  assert.equal((await call<AnnualView>("irpf.annual", { year: 2026 })).status, "non_resident");
});

test("R2: ручное основное средство — повтор того же запроса не создаёт второе; совпадение с расходом — предупреждение", async t => {
  const { call } = await stand(t);
  const manual = { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-10-05", isNew: true, source: null, costMinor: "45000" };
  const first = await call<{ asset: { id: string }; changed: boolean }>("irpf.saveAsset", manual);
  const again = await call<{ asset: { id: string }; changed: boolean }>("irpf.saveAsset", manual);
  assert.deepEqual([again.asset.id, again.changed], [first.asset.id, false]);
  assert.equal((await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.length, 1);
  assert.equal((await call<AssetPreview>("irpf.previewAsset", manual)).warning, null);
  // The laptop is already an expense of 01.07 (1 500,00): a manual one of 1 510,00 on 05.07 is very likely it.
  const twin = await call<AssetPreview>("irpf.previewAsset", { ...manual, title: "Ноутбук", inServiceOn: "2026-07-05", costMinor: "151000" });
  assert.equal(twin.warning, "Похоже, уже учтён расходом «AMAZON BUSINESS EU SARL» от 01.07.2026 на 1 500,00 € — привяжите его кнопкой «Амортизировать» у расхода, иначе вычет будет двойным.");
});

test("irpf: возмещение — по отметке компенсации расхода: «к компенсации» — расход полностью; «компенсировано» вне счёта — 0", async t => {
  const { call } = await stand(t);
  for (const row of [{ kind: "business", id: "business", name: "Синтетическое дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
    { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" }]) await call("registry.add", row);
  const key = { projectId: "project-p", expenseId: "tool" };
  await call("expenses.create", { clientId: "client-k", expense: { projectId: "project-p", id: "tool", supplier: "SYNTHTOOLS LTD", category: "other",
    date: "2026-10-10", minor: "4000", currency: "EUR", basis: "Licencia (sintética)" } });
  const tool = async () => (await call<DeductionsView>("irpf.deductions", { year: 2026 })).rows.find(row => row.id === "tool")!;
  assert.deepEqual([(await tool()).irpfMinor, (await tool()).reimbursed], ["4000", true]);
  await call("expenses.settleCompensation", { ...key, on: "2026-10-20" });
  assert.deepEqual([(await tool()).irpfMinor, (await tool()).note?.includes("Компенсировано клиентом 20.10.2026 вне счёта: нетто 0")], ["0", true]);
});

const archive130 = async (call: Call, quarter: number) => {
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: `per-${quarter}t`, taxpayerId: "tp", year: 2026, code: `${quarter}T` });
  await add({ kind: "document", id: `doc-${quarter}`, periodId: `per-${quarter}t`, name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await add({ kind: "declaration", id: `dec-${quarter}`, periodId: `per-${quarter}t`, documentId: `doc-${quarter}`, model: "130", formVersion: "2026",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
};
const manual = (id: string, costMinor: string, inServiceOn: string) => ({ id, title: id, group: "information", inServiceOn, isNew: true, source: null, costMinor });
const version = (from: string, appliedFrom: string | null = null) => ({ from, appliedFrom, unitLimitMinor: "60000", annualCapMinor: "2500000",
  source: "Синтетика: решение владельца", setBy: "owner" });
type RulesView = { rows: { from: string; setBy: string; effectiveFrom: string }[]; closedThrough: string | null; firstOpenDay: string | null };

test("пороги: закон 300 €; поданная 130 за 3T — версия с 01.06 отказ, «применить с 01.10» — да; закрытое средство не меняется", async t => {
  const { call } = await stand(t);
  assert.deepEqual(await call("irpf.rules"), { rows: [{ from: "2015-01-01", appliedFrom: null, unitLimitMinor: "30000", annualCapMinor: "2500000",
    source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law", effectiveFrom: "2015-01-01" }], closedThrough: null, firstOpenDay: null });
  await call("irpf.saveAsset", manual("a-aug", "45000", "2026-08-01"));
  await call("irpf.saveAsset", manual("a-oct", "45000", "2026-10-06"));
  await archive130(call, 3);
  const rules = await call<RulesView>("irpf.rules");
  assert.deepEqual([rules.closedThrough, rules.firstOpenDay], ["2026-09-30", "2026-10-01"]);
  // Reading froze the August asset: by the table.
  const methods = async () => (await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.map(row => [row.asset.id, row.method]);
  assert.deepEqual(await methods(), [["a-aug", "table"], ["a-oct", "table"]]);

  const refused = await call<{ ok: boolean; reason: string; affected: unknown[] }>("irpf.previewRule", version("2026-06-01"));
  assert.deepEqual([refused.ok, refused.affected], [false, []]);
  assert.equal(refused.reason, "Период по 30.09.2026 закрыт (поданы декларации): версия с 01.06.2026 изменила бы его вычеты. Укажите «применить с даты» не раньше 01.10.2026.");
  await assert.rejects(call("irpf.saveRule", version("2026-06-01")), { code: "invalid" });
  await assert.rejects(call("irpf.saveRule", version("2026-06-01", "2026-09-15")), { code: "invalid" });

  const applied = version("2026-06-01", "2026-10-01");
  const preview = await call<{ ok: boolean; text: string; affected: { assetId: string; before: string; after: string }[] }>("irpf.previewRule", applied);
  assert.deepEqual([preview.ok, preview.affected.map(row => [row.assetId, row.before, row.after])], [true, [["a-oct", "table", "free"]]]);
  assert.equal(preview.text, "Изменится: «a-oct» (06.10.2026) — по таблице → сразу. Закрытые периоды не меняются.");
  assert.deepEqual(await call("irpf.saveRule", applied), { rule: applied, changed: true });
  assert.deepEqual(await call("irpf.saveRule", applied), { rule: applied, changed: false });
  assert.deepEqual(await methods(), [["a-aug", "table"], ["a-oct", "free"]]);
  await assert.rejects(call("irpf.saveRule", { ...applied, setBy: "law" }), { code: "invalid" });

  // A year the owner closes freezes it whole: the version can no longer be removed.
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  assert.equal((await call<RulesView>("irpf.rules")).closedThrough, "2026-12-31");
  assert.deepEqual(await methods(), [["a-aug", "table"], ["a-oct", "free"]]);
  await assert.rejects(call("irpf.removeRule", { from: "2026-06-01" }), { code: "invalid" });
});

test("пороги: версия 600 € с 2027 — средства 2026 те же, 450 € 2027 — сразу; убрать можно, пока период открыт", async t => {
  const { call } = await stand(t);
  await call("irpf.saveAsset", manual("a450", "45000", "2026-11-02"));
  await call("irpf.saveAsset", manual("b450", "45000", "2027-02-01"));
  const next = version("2027-01-01");
  const preview = await call<{ ok: boolean; affected: { assetId: string }[] }>("irpf.previewRule", next);
  assert.deepEqual([preview.ok, preview.affected.map(row => row.assetId)], [true, ["b450"]]);
  await call("irpf.saveRule", next);
  const of = async (year: number) => (await call<DeductionsView>("irpf.deductions", { year })).depreciation.map(row => [row.asset.id, row.method, row.yearMinor]);
  // 450 × 26 % × 60/365 = 19,23.
  assert.deepEqual((await of(2026)).filter(row => row[0] === "a450"), [["a450", "table", "1923"]]);
  assert.deepEqual((await of(2027)).filter(row => row[0] === "b450"), [["b450", "free", "45000"]]);
  assert.deepEqual(await call("irpf.removeRule", { from: "2027-01-01" }), { removed: true });
  assert.deepEqual((await of(2027)).filter(row => row[0] === "b450").map(row => row[1]), ["table"]);
});
