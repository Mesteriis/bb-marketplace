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
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const storage = bb.storage.database();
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
  return { call, account: id, storage };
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
  // K2b: depreciation is the books' (per asset); the debit s1 has no IVA regime from the owner — 303 counts it by the
  // calculation's word, so its IRPF row stays the calculation's (spec, «K2b»: no IVA in both).
  assert.deepEqual(target.sources.expenses.rows.map(row => [row.id, row.description, row.minor, row.reason]),
    [["s1", "SYNTHCLOUD INC", "20000", "business"], ["expense:_general:inv-lap", "Амортизация: Ноутбук (синтетика)", "16775", "asset"]]);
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
  assert.deepEqual(await call("irpf.saveSettings", settings), { settings, changed: true, warnings: [] });
  assert.deepEqual(await call("irpf.saveSettings", settings), { settings, changed: false, warnings: [] });
  await assert.rejects(call("irpf.saveSettings", { ...settings, advanceRatePercent: 21 }), { code: "invalid" });

  const residence = await call<{ rows: { year: number; es: { status: string }; ru: { status: string }; stored: boolean }[] }>("irpf.residence");
  assert.deepEqual(residence.rows.map(row => [row.year, row.es.status, row.ru.status, row.stored]), [[2026, "resident", "nonresident", false]]);

  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-3t", taxpayerId: "tp", year: 2026, code: "3T" });
  await add({ kind: "document", id: "doc-130", periodId: "per-3t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-10-20",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await add({ kind: "declaration", id: "dec-130", periodId: "per-3t", documentId: "doc-130", model: "130", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await add({ kind: "payment", id: "pay-130", periodId: "per-3t", documentId: "doc-130", declarationId: "dec-130", paidOn: "2026-10-20",
    minor: "281785", reference: "NRC-SYNTH" });
  const annual = await call<AnnualView>("irpf.annual", { year: 2026 });
  // The owner's figures of Russia are known: shown beside, the main result without them.
  assert.deepEqual([annual.status, annual.advancesMinor, annual.foreign.state], ["estimated", "281785", "counted"]);
  assert.deepEqual(annual.advances.find(row => row.quarter === 3), { quarter: 3, filedMinor: "281785", estimateMinor: "0", note: null });

  const on = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, source: "Синтетика: решение владельца",
    review: "needs_review", includeForeign: true, foreignCredit: "art80" };
  // On without a variant of the credit: refused with the reason.
  await assert.rejects(call("irpf.saveResidence", { ...on, foreignCredit: null }), /выберите вариант: с зачётом по ст\. 80 LIRPF или без зачёта/u);
  assert.deepEqual(await call("irpf.saveResidence", on), { residence: on, changed: true });
  assert.deepEqual(await call("irpf.saveResidence", on), { residence: on, changed: false });
  const withForeign = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.equal(withForeign.foreign.state, "counted");
  assert.equal(withForeign.resultMinor, annual.foreign.state === "counted" ? annual.foreign.resultWithMinor : null);
  assert.notEqual(withForeign.resultMinor, annual.resultMinor);
  await call("irpf.saveResidence", { ...on, es: { status: "nonresident" }, ru: { status: "resident", daysInRussia: 200 }, includeForeign: false });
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
  await call("expenses.settleCompensation", { ...key, way: "separate", on: "2026-10-20" });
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
const version = (from: string, appliedFrom: string | null = null, unitLimitMinor = "60000", priority = 1) => ({ scope: "date", from, until: null,
  appliedFrom, unitLimitMinor, annualCapMinor: "2500000", source: "Синтетика: решение владельца", setBy: "owner", priority,
  priorityBasis: "Синтетика: письмо gestoría", sphere: { groups: null, condition: "new" } });
type RulesView = { rows: { id: string; from: string; setBy: string; effectiveFrom: string; unitLimitMinor: string }[]; closedThrough: string | null;
  firstOpenDay: string | null };

test("пороги: закон 300 €; поданная 130 за 3T — версия с 01.06 отказ, «применить с 01.10» — да; закрытое средство не меняется", async t => {
  const { call } = await stand(t);
  assert.deepEqual(await call("irpf.rules"), { rows: [{ id: "law-2015-01-01", scope: "period", from: "2015-01-01", until: null, appliedFrom: null, unitLimitMinor: "30000", annualCapMinor: "2500000",
    source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law", priority: 0, priorityBasis: "общая норма LIS 12.3.e",
    sphere: { groups: null, condition: "new" }, effectiveFrom: "2015-01-01" }], closedThrough: null, firstOpenDay: "2026-01-01" });
  await call("irpf.saveAsset", manual("a-aug", "45000", "2026-08-01"));
  await call("irpf.saveAsset", manual("a-oct", "45000", "2026-10-06"));
  await archive130(call, 3);
  const rules = await call<RulesView>("irpf.rules");
  assert.deepEqual([rules.closedThrough, rules.firstOpenDay], ["2026-09-30", "2026-10-01"]);
  // Filing the 130 froze the August asset: by the table.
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
  assert.equal(preview.text, "Изменится: «a-oct» (06.10.2026) — по таблице → сразу, правило: версия владельца 600,00 € за единицу, по дате ввода с 01.10.2026; приоритет 1 (Синтетика: письмо gestoría). Закрытые периоды не меняются.");
  const saved = await call<{ rule: { id: string }; changed: boolean }>("irpf.saveRule", applied);
  assert.equal(saved.changed, true);
  assert.deepEqual(await call("irpf.saveRule", applied), { rule: { id: saved.rule.id, ...applied }, changed: false });
  assert.deepEqual(await methods(), [["a-aug", "table"], ["a-oct", "free"]]);
  await assert.rejects(call("irpf.saveRule", { ...applied, setBy: "law" }), { code: "invalid" });

  // A year the owner closes freezes it whole: the version can no longer be removed.
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  assert.equal((await call<RulesView>("irpf.rules")).closedThrough, "2026-12-31");
  assert.deepEqual(await methods(), [["a-aug", "table"], ["a-oct", "free"]]);
  await assert.rejects(call("irpf.removeRule", { id: saved.rule.id }), { code: "invalid" });
});

test("пороги: версия 600 € с 2027 — средства 2026 те же, 450 € 2027 — сразу; убрать можно, пока период открыт", async t => {
  const { call } = await stand(t);
  await call("irpf.saveAsset", manual("a450", "45000", "2026-11-02"));
  await call("irpf.saveAsset", manual("b450", "45000", "2027-02-01"));
  const next = version("2027-01-01");
  const preview = await call<{ ok: boolean; affected: { assetId: string }[] }>("irpf.previewRule", next);
  assert.deepEqual([preview.ok, preview.affected.map(row => row.assetId)], [true, ["b450"]]);
  const nextId = (await call<{ rule: { id: string } }>("irpf.saveRule", next)).rule.id;
  const of = async (year: number) => (await call<DeductionsView>("irpf.deductions", { year })).depreciation.map(row => [row.asset.id, row.method, row.yearMinor]);
  // 450 × 26 % × 60/365 = 19,23.
  assert.deepEqual((await of(2026)).filter(row => row[0] === "a450"), [["a450", "table", "1923"]]);
  assert.deepEqual((await of(2027)).filter(row => row[0] === "b450"), [["b450", "free", "45000"]]);
  assert.deepEqual(await call("irpf.removeRule", { id: nextId }), { removed: true });
  assert.deepEqual((await of(2027)).filter(row => row[0] === "b450").map(row => row[1]), ["table"]);
});

const quarterDepreciation = async (call: Call, quarter: number) =>
  (await call<DeductionsView>("irpf.deductions", { year: 2026 })).quarters[quarter - 1].depreciationMinor;

test("E1: версии неизменяемы — «изменить» = новая версия; закрытый 1T не меняется ни на цент, строка 600 € остаётся", async t => {
  const { call } = await stand(t);
  const own600 = await call<{ rule: { id: string } }>("irpf.saveRule", version("2026-01-01"));
  await call("irpf.saveAsset", manual("a450", "45000", "2026-02-01"));
  assert.equal(await quarterDepreciation(call, 1), "45000");
  await archive130(call, 1);
  // The same priority over the same days is a conflict; the change takes a higher one.
  await assert.rejects(call("irpf.saveRule", version("2026-01-01", "2026-04-01", "30000")), { code: "invalid" });
  const lower = await call<{ rule: { id: string }; changed: boolean }>("irpf.saveRule", version("2026-01-01", "2026-04-01", "30000", 2));
  assert.notEqual(lower.rule.id, own600.rule.id);
  assert.equal(await quarterDepreciation(call, 1), "45000");
  const rows = (await call<RulesView>("irpf.rules")).rows.map(row => [row.setBy, row.effectiveFrom, row.unitLimitMinor]);
  assert.deepEqual(rows, [["law", "2015-01-01", "30000"], ["owner", "2026-01-01", "60000"], ["owner", "2026-04-01", "30000"]]);
  await assert.rejects(call("irpf.removeRule", { id: own600.rule.id }), { code: "invalid" });
  // Without closed periods a version may not start before the first open day (the start of the year without a profile).
  await assert.rejects(call("irpf.saveRule", version("2015-01-01", "2026-03-01")), { code: "invalid" });
  await assert.rejects(call("irpf.saveRule", version("2026-06-01", null, "0")), { code: "invalid" });
});

test("E2 и закрытый период: правка средства открытого периода пересчитывает; средство с датой в закрытом 1T — отказ", async t => {
  const { call } = await stand(t);
  await call("irpf.saveAsset", manual("open", "25000", "2026-05-04"));
  assert.equal((await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.find(row => row.asset.id === "open")?.method, "free");
  await archive130(call, 1);
  await call("irpf.saveAsset", manual("open", "90000", "2026-05-04"));
  const open = (await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.find(row => row.asset.id === "open")!;
  // 900 × 26 % × 242/365 = 155,145 → 155,15.
  assert.deepEqual([open.method, open.yearMinor, open.asset.writeOff ?? null], ["table", "15515", null]);
  const before = await quarterDepreciation(call, 1);
  await assert.rejects(call("irpf.saveAsset", manual("march", "25000", "2026-03-01")), {
    code: "invalid", message: "Период по 31.03.2026 закрыт (поданы декларации или год закрыт): средство с датой 01.03.2026 не добавить и не изменить — вычеты закрытого периода не меняются." });
  await assert.rejects(call("irpf.saveAsset", manual("open", "90000", "2026-03-15")), { code: "invalid" });
  assert.equal(await quarterDepreciation(call, 1), before);
});

test("снимок пишется при закрытии (подача 130, «год закрыт»), а чтения ничего не пишут", async t => {
  const { call, storage } = await stand(t);
  await call("irpf.saveAsset", manual("feb", "25000", "2026-02-02"));
  await call("irpf.saveAsset", manual("nov", "45000", "2026-11-02"));
  const writeOff = async (id: string) => (await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation
    .find(row => row.asset.id === id)?.asset.writeOff?.method ?? null;
  assert.equal(await writeOff("feb"), null);
  await archive130(call, 1);
  assert.equal(await writeOff("feb"), "free");
  assert.equal(await writeOff("nov"), null);
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  assert.equal(await writeOff("nov"), "table");
  await assert.rejects(call("irpf.removeAsset", { id: "nov" }), { code: "invalid" });
});

test("чтения не пишут: вычеты, предпросмотры, цель 130 и годовая оценка не меняют средства, версии и журнал", async t => {
  const { call, storage } = await stand(t);
  await call("irpf.saveAsset", manual("feb", "25000", "2026-02-02"));
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "per-1t", taxpayerId: "tp", year: 2026, code: "1T" });
  const tables = () => ["ledger_irpf_assets", "ledger_irpf_low_value_rules", "ledger_irpf_years", "ledger_spain_tax_journal"]
    .map(table => storage.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
  const before = JSON.stringify(tables());
  await call("irpf.deductions", { year: 2026 });
  await call("irpf.previewRule", version("2026-06-01"));
  await call("irpf.previewAsset", manual("x", "45000", "2026-11-02"));
  await call("cashflow.view");
  await call("irpf.annual", { year: 2026 });
  await call("irpf.rules");
  assert.equal(JSON.stringify(tables()), before);
});

test("пороги по налоговому периоду: версия на 2027 — предпросмотр называет правило; при закрытом 3T период 2026 — только с 2027", async t => {
  const { call } = await stand(t);
  await call("irpf.saveAsset", manual("dec26", "45000", "2026-12-20"));
  await call("irpf.saveAsset", manual("mar27", "45000", "2027-03-15"));
  const period = { ...version("2027-01-01"), scope: "period" };
  const preview = await call<{ ok: boolean; text: string }>("irpf.previewRule", period);
  assert.equal(preview.text, "Изменится: «mar27» (15.03.2027) — по таблице → сразу, правило: версия владельца 600,00 € за единицу, по налоговым периодам с 2027; приоритет 1 (Синтетика: письмо gestoría). Закрытые периоды не меняются.");
  await archive130(call, 3);
  const in2026 = await call<{ ok: boolean; reason: string }>("irpf.previewRule", { ...version("2026-01-01"), scope: "period" });
  assert.deepEqual([in2026.ok, in2026.reason], [false,
    "Период по 30.09.2026 закрыт (поданы декларации): версия по налоговому периоду 2026 изменила бы его вычеты. Укажите «применить с налогового периода» не раньше 2027."]);
  await assert.rejects(call("irpf.saveRule", { ...version("2026-01-01", "2026-10-01"), scope: "period" }), { code: "invalid" });
  const saved = await call<{ changed: boolean }>("irpf.saveRule", { ...version("2026-01-01", "2027-01-01"), scope: "period" });
  assert.equal(saved.changed, true);
  const methods = async (year: number) => (await call<DeductionsView>("irpf.deductions", { year })).depreciation
    .filter(row => row.asset.inServiceOn.startsWith(`${year}`)).map(row => [row.asset.id, row.method]);
  assert.deepEqual([await methods(2026), await methods(2027)], [[["dec26", "table"]], [["mar27", "free"]]]);
});

test("E8: закрытость проверяется и по дате расхода-источника — расход 3T при поданной 3T не переводится и не возвращается", async t => {
  const { call } = await stand(t);
  // The laptop expense is of 01.07.2026: the III quarter. Converted while open, then the 130 of the III quarter is filed.
  await call("irpf.saveAsset", { ...fromExpense, inServiceOn: "2026-10-01" });
  await archive130(call, 3);
  const before = JSON.stringify((await call<DeductionsView>("irpf.deductions", { year: 2026 })).quarters);
  await assert.rejects(call("irpf.removeAsset", { id: "expense:_general:inv-lap" }), {
    code: "invalid", message: "Расход от 01.07.2026 относится к закрытому периоду (по 30.09.2026): перевести его в основное средство или вернуть из него нельзя — вычеты закрытого периода не меняются." });
  await assert.rejects(call("irpf.saveAsset", { ...fromExpense, inServiceOn: "2026-11-01" }), { code: "invalid" });
  assert.equal(JSON.stringify((await call<DeductionsView>("irpf.deductions", { year: 2026 })).quarters), before);
});

test("E8: средство с вводом в открытом периоде из расхода закрытого периода — отказ", async t => {
  const { call } = await stand(t);
  await archive130(call, 3);
  await assert.rejects(call("irpf.saveAsset", { ...fromExpense, inServiceOn: "2026-10-01" }), { code: "invalid" });
});

test("lex specialis через RPC: специальная для information p10 главнее; равный приоритет — отказ с объяснением", async t => {
  const { call } = await stand(t);
  const special = { ...version("2026-01-01", null, "60000", 10), priorityBasis: "lex specialis: синтетическая норма",
    sphere: { groups: ["information"], condition: "new" } };
  await call("irpf.saveRule", special);
  await call("irpf.saveAsset", manual("pc", "55000", "2026-11-02"));
  await call("irpf.saveAsset", { ...manual("desk", "55000", "2026-11-02"), group: "furniture" });
  const rows = (await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.sort((a, b) => b.asset.id.localeCompare(a.asset.id));
  assert.deepEqual(rows.map(row => [row.asset.id, row.method]), [["pc", "free"], ["desk", "table"]]);
  assert.equal(rows[0].rule, "версия владельца 600,00 € за единицу, по дате ввода с 01.01.2026; приоритет 10 (lex specialis: синтетическая норма)");
  await assert.rejects(call("irpf.saveRule", { ...version("2026-06-01", null, "50000", 10), sphere: { groups: null, condition: "new" } }), {
    code: "invalid", message: /^Конфликт: версия владельца 600,00 € за единицу, по дате ввода с 01\.01\.2026 с тем же приоритетом 10/u });
});

test("RPC версии: нарушение формы — причина с полем; старый формат таблицы версий — явный отказ, пустой — пересоздаётся", async t => {
  const { call, storage } = await stand(t);
  await assert.rejects(call("irpf.saveRule", { ...version("2027-01-01"), scope: "period", until: "2027-06-30" }), {
    code: "invalid", message: "По: Налоговый период IRPF — календарный год: конец 31 декабря." });
  await assert.rejects(call("irpf.previewRule", { ...version("2027-01-01"), scope: "period", appliedFrom: "2027-03-01" }), {
    code: "invalid", message: "Применить с: Применить можно с налогового периода — с 1 января." });
  // A row in the shape of a build before 8fa84d00 is refused by name, not dropped.
  storage.prepare("INSERT INTO ledger_irpf_low_value_rules (id, body, at) VALUES (?, ?, ?)").run("old",
    JSON.stringify({ from: "2026-01-01", appliedFrom: null, unitLimitMinor: "60000", annualCapMinor: "2500000", source: "Синтетика", setBy: "owner" }),
    "2026-12-04T10:00:00Z");
  await assert.rejects(call("irpf.rules"), { code: "invalid",
    message: "Версии порога escaso valor в формате промежуточной сборки (до 8fa84d00) не читаются: живых данных этого формата нет — восстановите копию 56170d9f или более новую и задайте версии заново." });
});

test("старая таблица версий по «from»: пустая — пересоздаётся по id, с записями — отказ", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { openIrpfStore, IrpfFormatError } = await import("../../src/adapters/bb/irpf/store.ts");
  const raw = new DatabaseSync(":memory:");
  const db = { exec: (sql: string) => raw.exec(sql), prepare: (sql: string) => raw.prepare(sql) } as never;
  raw.exec(`CREATE TABLE ledger_spain_tax_journal (sequence INTEGER PRIMARY KEY, actor_id TEXT, at TEXT, action TEXT, detail TEXT);
    CREATE TABLE ledger_irpf_low_value_rules ("from" TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL) STRICT;`);
  assert.deepEqual(openIrpfStore(db).rules.all(), []);
  assert.deepEqual(raw.prepare("SELECT name FROM pragma_table_info('ledger_irpf_low_value_rules') ORDER BY cid").all().map(row => row.name), ["id", "body", "at"]);
  const other = new DatabaseSync(":memory:");
  const db2 = { exec: (sql: string) => other.exec(sql), prepare: (sql: string) => other.prepare(sql) } as never;
  other.exec(`CREATE TABLE ledger_irpf_low_value_rules ("from" TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL) STRICT;
    INSERT INTO ledger_irpf_low_value_rules VALUES ('2026-01-01', '{}', 'x');`);
  assert.throws(() => openIrpfStore(db2).rules.all(), IrpfFormatError);
});

test("существующий конфликт: отметка в цели 130 и в модели 100; «Год закрыт» предупреждает и фиксирует «по таблице» с честным основанием", async t => {
  const { call, storage } = await stand(t);
  await call("irpf.saveAsset", manual("pc", "45000", "2026-11-02"));
  // Two versions of one priority written past the checks (as a migration might leave them).
  for (const id of ["c1", "c2"]) storage.prepare("INSERT INTO ledger_irpf_low_value_rules (id, body, at) VALUES (?, ?, ?)").run(id,
    JSON.stringify({ id, ...version("2026-01-01", null, "60000", 3) }), "2026-12-04T10:00:00Z");
  const line = "Конфликт версий порога escaso valor: 1 — укажите приоритет и основание; расчёт неполный.";
  assert.ok((await call<CashflowView>("cashflow.view")).taxTarget.notes.includes(line));
  assert.ok((await call<{ notes: string[] }>("irpf.annual", { year: 2026 })).notes.includes(line));
  const closed = await call<{ warnings: string[] }>("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null,
    review: "needs_review", closed: true });
  assert.deepEqual(closed.warnings, ["«pc» (02.11.2026): конфликт версий порога — зафиксировано по таблице."]);
  const row = (await call<DeductionsView>("irpf.deductions", { year: 2026 })).depreciation.find(item => item.asset.id === "pc")!;
  assert.deepEqual([row.method, row.rule], ["table", "зафиксировано при закрытии периода: конфликт версий порога с приоритетом 3 — по таблице"]);
});
