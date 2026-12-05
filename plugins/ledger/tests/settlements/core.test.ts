import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advanceOf, balancesOf, invoiceRestOf, reconcileRegister, turnoverOf,
} from "../../src/core/settlements/balance.ts";
import { planPayment, proposeAllocation, SettlementError } from "../../src/core/settlements/payment.ts";
import { postingsOf, type SettlementDocument } from "../../src/core/settlements/posting.ts";

const deal = { clientId: "client", contractId: "deal", currency: "EUR" };
const invoice = (id: string, date: string, totalMinor: string, extra: Partial<Extract<SettlementDocument, { kind: "invoice" }>> = {}) =>
  ({ kind: "invoice" as const, id, ...deal, date, totalMinor, ...extra });
const payment = (id: string, date: string, allocations: { invoiceId: string; minor: string }[], advanceMinor = "0", feeMinor = "0",
  extra: Partial<Extract<SettlementDocument, { kind: "payment" }>> = {}) =>
  ({ kind: "payment" as const, id, ...deal, account: "acc", operationId: `op-${id}`, date, feeMinor, allocations, advanceMinor, ...extra });
const moves = (docs: SettlementDocument[]) => docs.flatMap(postingsOf);

test("ручной счёт 7 856,00 € от 04.12, оплаты 5 000,00 € 10.12 и 2 856,00 € 20.12: остаток 2 856,00, затем 0; движения литералами", () => {
  const issued = invoice("manual:a", "2026-12-04", "785600");
  const first = payment("p1", "2026-12-10", [{ invoiceId: "manual:a", minor: "500000" }]);
  const second = payment("p2", "2026-12-20", [{ invoiceId: "manual:a", minor: "285600" }]);
  assert.deepEqual(balancesOf(moves([issued, first])), [{ ...deal, minor: "285600" }]);
  assert.deepEqual(balancesOf(moves([issued, first, second])), [{ ...deal, minor: "0" }]);
  assert.deepEqual(moves([issued, first, second]), [
    { id: '["invoice","manual:a"]', ...deal, date: "2026-12-04", kind: "invoice", invoiceId: "manual:a", document: "manual:a", minor: "785600", reverses: null },
    { id: '["payment","p1",0]', ...deal, date: "2026-12-10", kind: "payment", invoiceId: "manual:a", document: "p1", minor: "-500000", reverses: null },
    { id: '["payment","p2",0]', ...deal, date: "2026-12-20", kind: "payment", invoiceId: "manual:a", document: "p2", minor: "-285600", reverses: null },
  ]);
  assert.equal(invoiceRestOf(moves([issued, first]), "manual:a"), 285600n);
});

test("один платёж 3 000 € на счета 1 000 и 2 500: предложение по старшим, первый оплачен, у второго остаток 500", () => {
  const open = [
    { invoiceId: "late", date: "2026-11-30", number: "2", restMinor: "250000" },
    { invoiceId: "early", date: "2026-10-31", number: "1", restMinor: "100000" },
  ];
  assert.deepEqual(proposeAllocation(open, 300000n), { allocations: [
    { invoiceId: "early", minor: "100000" }, { invoiceId: "late", minor: "200000" }], advanceMinor: "0" });
  const plan = planPayment({ netMinor: "300000", feeMinor: "0", open, allocations: [
    { invoiceId: "early", minor: "100000" }, { invoiceId: "late", minor: "200000" }] });
  const all = moves([invoice("early", "2026-10-31", "100000"), invoice("late", "2026-11-30", "250000"),
    payment("p", "2026-12-01", plan.allocations, plan.advanceMinor)]);
  assert.deepEqual([invoiceRestOf(all, "early"), invoiceRestOf(all, "late")], [0n, 50000n]);
});

test("переплата: счёт 1 000, платёж 1 200 → аванс 200; следующий счёт 500 с зачётом аванса → остаток 300", () => {
  const open = [{ invoiceId: "a", date: "2026-10-31", number: "1", restMinor: "100000" }];
  const plan = planPayment({ netMinor: "120000", feeMinor: "0", open, allocations: [{ invoiceId: "a", minor: "100000" }] });
  assert.deepEqual(plan, { allocations: [{ invoiceId: "a", minor: "100000" }], advanceMinor: "20000" });
  const paid = moves([invoice("a", "2026-10-31", "100000"), payment("p", "2026-11-05", plan.allocations, plan.advanceMinor)]);
  assert.deepEqual([balancesOf(paid), advanceOf(paid, deal)], [[{ ...deal, minor: "-20000" }], 20000n]);
  const offset = { kind: "offset" as const, id: "z", ...deal, date: "2026-11-30", invoiceId: "b", minor: "20000" };
  const all = [...paid, ...moves([invoice("b", "2026-11-30", "50000"), offset])];
  assert.deepEqual([balancesOf(all), invoiceRestOf(all, "b"), advanceOf(all, deal)], [[{ ...deal, minor: "30000" }], 30000n, 0n]);
  assert.deepEqual(moves([offset]).map(row => [row.id, row.invoiceId, row.minor]), [
    ['["offset","z","advance"]', null, "20000"], ['["offset","z","invoice"]', "b", "-20000"]]);
});

test("распределение больше остатка счёта или больше поступления — отказ; комиссия входит в оплаченное", () => {
  const open = [{ invoiceId: "a", date: "2026-10-31", number: "1", restMinor: "100000" }];
  assert.throws(() => planPayment({ netMinor: "200000", feeMinor: "0", open, allocations: [{ invoiceId: "a", minor: "100001" }] }), SettlementError);
  assert.throws(() => planPayment({ netMinor: "50000", feeMinor: "0", open, allocations: [{ invoiceId: "a", minor: "60000" }] }), SettlementError);
  assert.throws(() => planPayment({ netMinor: "50000", feeMinor: "0", open, allocations: [{ invoiceId: "x", minor: "100" }] }), SettlementError);
  const plan = planPayment({ netMinor: "99000", feeMinor: "1000", open, allocations: [{ invoiceId: "a", minor: "100000" }] });
  const all = moves([invoice("a", "2026-10-31", "100000"), payment("p", "2026-11-05", plan.allocations, plan.advanceMinor, "1000")]);
  assert.deepEqual(all.slice(1).map(row => [row.kind, row.invoiceId, row.minor]), [["payment", "a", "-99000"], ["fee", "a", "-1000"]]);
  assert.equal(invoiceRestOf(all, "a"), 0n);
});

test("аннулирование: исходное движение на месте, сторно со ссылкой, остаток 0", () => {
  const all = moves([invoice("manual:v", "2026-12-04", "50000", { voided: { id: "void-1", on: "2026-12-06" } })]);
  assert.deepEqual(all, [
    { id: '["invoice","manual:v"]', ...deal, date: "2026-12-04", kind: "invoice", invoiceId: "manual:v", document: "manual:v", minor: "50000", reverses: null },
    { id: '["void","manual:v"]', ...deal, date: "2026-12-06", kind: "void", invoiceId: "manual:v", document: "void-1", minor: "-50000",
      reverses: '["invoice","manual:v"]' },
  ]);
  assert.deepEqual(balancesOf(all), [{ ...deal, minor: "0" }]);
});

test("отвязка платежа — сторно каждого движения датой отвязки, исходные на месте", () => {
  const unlinked = payment("p", "2026-12-10", [{ invoiceId: "a", minor: "40000" }], "10000", "500", { unlinked: { id: "u", on: "2026-12-12" } });
  assert.deepEqual(postingsOf(unlinked).map(row => [row.id, row.kind, row.invoiceId, row.date, row.minor, row.reverses, row.document]), [
    ['["payment","p",0]', "payment", "a", "2026-12-10", "-39500", null, "p"],
    ['["fee","p"]', "fee", "a", "2026-12-10", "-500", null, "p"],
    ['["advance","p"]', "advance", null, "2026-12-10", "-10000", null, "p"],
    ['["payment","p",0,"storno"]', "payment", "a", "2026-12-12", "39500", '["payment","p",0]', "u"],
    ['["fee","p","storno"]', "fee", "a", "2026-12-12", "500", '["fee","p"]', "u"],
    ['["advance","p","storno"]', "advance", null, "2026-12-12", "10000", '["advance","p"]', "u"],
  ]);
});

test("прежняя связь банковской сверки: оплата и комиссия операции", () => {
  assert.deepEqual(postingsOf({ kind: "legacy_payment", ...deal, account: "acc", operationId: "op", invoiceId: "imported:a:2026:5",
    date: "2026-11-02", netMinor: "717000", feeMinor: "500" }).map(row => [row.id, row.kind, row.minor, row.document]), [
    ['["payment","acc","op"]', "payment", "-717000", '["bank","acc","op"]'],
    ['["fee","acc","op"]', "fee", "-500", '["bank","acc","op"]'],
  ]);
});

test("EUR и RUB не складываются в остатке клиента", () => {
  const all = moves([invoice("e", "2026-10-31", "100000"), invoice("r", "2026-10-31", "9000000", { currency: "RUB", contractId: "ru" })]);
  assert.deepEqual(balancesOf(all), [
    { clientId: "client", contractId: "deal", currency: "EUR", minor: "100000" },
    { clientId: "client", contractId: "ru", currency: "RUB", minor: "9000000" },
  ]);
});

test("обороты за период: начальный остаток, начислено, оплачено, аванс, конечный", () => {
  const all = moves([invoice("a", "2026-10-31", "100000"), invoice("b", "2026-11-30", "50000"),
    payment("p", "2026-11-05", [{ invoiceId: "a", minor: "100000" }], "20000")]);
  assert.deepEqual(turnoverOf(all, "2026-11-01", "2026-11-30"), [{ ...deal, openingMinor: "100000", chargedMinor: "50000",
    paidMinor: "100000", advanceMinor: "20000", offsetMinor: "0", closingMinor: "30000" }]);
});

test("страж: регистр = пересчёт; лишнее, недостающее и изменённое движение видны", () => {
  const expected = moves([invoice("a", "2026-10-31", "100000"), invoice("b", "2026-11-30", "50000")]);
  assert.deepEqual(reconcileRegister(expected, expected), { ok: true, missing: [], extra: [], changed: [] });
  const stored = [{ ...expected[0], minor: "90000" }, { ...expected[0], id: "stray" }];
  assert.deepEqual(reconcileRegister(stored, expected), { ok: false, missing: ['["invoice","b"]'], extra: ["stray"], changed: ['["invoice","a"]'] });
});
