// Tax audit № 7–8 (RIRPF art. 110.1.a, 110.3.a, 110.3.c; AEAT instructions of model 130, casillas 04–19): the owner's
// withholdings (casilla 06) and last year's net income (casilla 13), the negative result carried (casilla 15).
import assert from "node:assert/strict";
import { test } from "node:test";
import { yearTaxTarget, type AdvanceFacts, type CashOperation } from "../../src/core/cashflow/tax.ts";

const regime = { method: "simplified" as const, activity: "professional" as const, startsOn: "2026-06-01", source: "Синтетика", confirmed: true };
const receipt = (id: string, date: string, minor: string): CashOperation => ({ account: "biz", id, date, minor, currency: "EUR",
  description: `Transferencia ${id}`, accountTitle: "BBVA", region: "ES", sphere: "business", category: null, source: "owner", invoice: { id },
  expense: null, subscription: null });
const target = (operations: CashOperation[], today: string, facts?: AdvanceFacts) => yearTaxTarget({ today, operations,
  subscriptions: new Map(), archivePayments: [], regime, ...facts ? { advanceFacts: new Map([[2026, facts]]) } : {} });
// P: the first activity from June, net 10 000 € before gastos difíciles; 5 % of them (500 €), 20 % of 9 500 €.
const june = [receipt("p", "2026-06-15", "1000000")];

test("P: без данных о прошлом годе — прежние 1 900 € и предупреждение про графу 13", () => {
  const view = target(june, "2026-07-05");
  assert.equal(view.quarters[1].estimateMinor, "190000");
  assert.ok(view.notes.some(note => /графа 13.*не внесён/u.test(note)));
});

test("P: деятельности в 2025 не было (доход считается 0) — уменьшение 100 €: 1 800 €", () => {
  assert.equal(target(june, "2026-07-05", { previousNet: { kind: "none" } }).quarters[1].estimateMinor, "180000");
});

test("P: удержания клиентов 150 € во II квартале (графа 06) и уменьшение 100 € — 1 650 €", () => {
  const view = target(june, "2026-07-05", { previousNet: { kind: "none" }, withholdingQuartersMinor: ["0", "15000", "0", "0"] });
  assert.equal(view.quarters[1].estimateMinor, "165000");
});

test("графа 13 по доходу прошлого года: 9 000 € — 100, 9 000,01 € — 75, 12 000 € — 25, 12 000,01 € — 0", () => {
  const second = (minor: string) => target(june, "2026-07-05", { previousNet: { kind: "amount", minor } }).quarters[1].estimateMinor;
  assert.deepEqual(["900000", "900001", "1200000", "1200001"].map(second), ["180000", "182500", "187500", "190000"]);
});

test("отрицательный результат II квартала (76 − 100 = −24 €) вычитается в III квартале (графа 15): 1 776 €", () => {
  const view = target([receipt("a", "2026-06-15", "40000"), receipt("b", "2026-08-10", "1000000")], "2026-10-05", { previousNet: { kind: "none" } });
  assert.deepEqual(view.quarters.slice(1, 3).map(row => row.estimateMinor), ["0", "177600"]);
});

test("без удержаний и графы 13 расчёт прежний и для поданного квартала: III = 20 % нарастающим − поданное во II", () => {
  const ops = [receipt("a", "2026-06-15", "1000000"), receipt("b", "2026-08-10", "1000000")];
  const filed = yearTaxTarget({ today: "2026-10-05", operations: ops, subscriptions: new Map(), regime,
    archivePayments: [{ id: "p2", model: "130", year: 2026, declarationId: "d2", quarter: 2, paidOn: "2026-07-10", minor: "150000", bank: null }],
    archiveDeclarations: [{ id: "d2", model: "130", year: 2026, quarter: 2 }] });
  // 20 000 − 5 % (1 000) = 19 000 × 20 % = 3 800 − 1 500 filed = 2 300.
  assert.equal(filed.quarters[2].estimateMinor, "230000");
});

// Z: the archive has the quarter's 130 and the owner entered its result 180 €; no payment yet.
import { annualEstimate } from "../../src/core/irpf/annual.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { residenceFor } from "../../src/core/spain-tax/residence.ts";
import { reconcileYear } from "../../src/core/spain-tax/reconcile.ts";

test("Z: подано 180 € без платежа — цель: подано 180, оплачено 0, к уплате 180; оценка 100 говорит «подан, не оплачен», а не «ещё не подан»", () => {
  const view = yearTaxTarget({ today: "2026-10-25", operations: june, subscriptions: new Map(), regime, archivePayments: [],
    archiveDeclarations: [{ id: "d3", model: "130", year: 2026, quarter: 3, resultMinor: "18000" }] });
  const third = view.quarters[2];
  assert.deepEqual([third.filedMinor, third.paidMinor, third.unpaidMinor], ["18000", "0", "18000"]);
  const annual = annualEstimate({ year: 2026, residence: residenceFor([], 2026), settings: defaultSettings(2026), method: "simplified",
    incomeMinor: "1000000", expensesMinor: "0", quarters: view.quarters.map(row => ({ quarter: row.quarter, filedMinor: row.filedMinor,
      estimateMinor: row.estimateMinor, state: row.state, unpaidMinor: row.unpaidMinor })) });
  assert.equal(annual.advances[2].note, "Подан 180,00 €, по архиву AEAT не оплачено 180,00 € — если оплачено банком, внесите платёж в архив; можно ли вычесть неоплаченный аванс в 100, сверьте с бухгалтером.");
});

test("сверка: внесённый результат 130 — графа 19, а не casilla 71 из 303", () => {
  const view = reconcileYear({ year: 2026, quarters: [3], vat: [], irpf: [{ quarter: 3, estimateMinor: "18000" }],
    filed: [{ model: "130", quarter: 3, payments: [], result: { resultMinor: "18000", pendingMinor: "0" }, declarationId: "d3" }] });
  assert.equal(view.rows.find(row => row.model === "130")?.filedSource, "Результат поданной 130 (графа 19), внесён владельцем");
});

test("удержания по кварталам (300 €) расходятся с удержаниями года (0 €) — оценка 100 предупреждает, считает годовые", () => {
  const annual = annualEstimate({ year: 2026, residence: residenceFor([], 2026), method: "simplified", incomeMinor: "1000000", expensesMinor: "0",
    settings: { ...defaultSettings(2026), withholdingQuartersMinor: ["0", "15000", "15000", "0"] }, quarters: [] });
  assert.ok(annual.notes.includes("Удержания по кварталам (графа 06 модели 130) — 300,00 €, удержания года — 0,00 €: модель 100 считает удержания года; сверьте в «Решениях года»."));
});

// Review 1 of the second queue, finding 8: art. 110.3.a RIRPF — withholdings are deducted by professional activities; the
// kind of activity not confirmed in the data — the figure as now, the accountant asked; never chosen for the owner.
test("графа 06: деятельность «business» (подтверждена) — удержания не вычитаются, 1 800 € и заметка; не подтверждена — 1 650 € и «ждёт бухгалтера»", () => {
  const facts: AdvanceFacts = { previousNet: { kind: "none" }, withholdingQuartersMinor: ["0", "15000", "0", "0"] };
  const business = yearTaxTarget({ today: "2026-07-05", operations: june, subscriptions: new Map(), archivePayments: [],
    regime: { ...regime, activity: "business" }, advanceFacts: new Map([[2026, facts]]) });
  assert.equal(business.quarters[1].estimateMinor, "180000");
  assert.ok(business.notes.includes("Удержания клиентов (графа 06) не вычтены: деятельность — предпринимательская, а по ст. 110.3.a RIRPF их вычитают профессионалы — ждёт бухгалтера."));
  const unconfirmed = yearTaxTarget({ today: "2026-07-05", operations: june, subscriptions: new Map(), archivePayments: [],
    regime: { ...regime, confirmed: false }, advanceFacts: new Map([[2026, facts]]) });
  assert.equal(unconfirmed.quarters[1].estimateMinor, "165000");
  assert.ok(unconfirmed.notes.includes("Удержания клиентов (графа 06) вычтены, но вид деятельности не подтверждён: по ст. 110.3.a RIRPF их вычитают только профессионалы — ждёт бухгалтера."));
  // Confirmed professional: deducted, no such note.
  const professional = target(june, "2026-07-05", facts);
  assert.equal(professional.notes.some(note => note.startsWith("Удержания клиентов (графа 06)")), false);
});
