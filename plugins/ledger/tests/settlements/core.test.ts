import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advanceOf, balancesOf, invoiceRestOf, turnoverOf,
} from "../../src/core/settlements/balance.ts";
import { planPayment, proposeAllocation, SettlementError } from "../../src/core/settlements/payment.ts";
import { movesOf, retiredDocuments, type SettlementDocument } from "../../src/core/settlements/posting.ts";
import { checkRegister, correctionsOf, postingOf, type StoredMove } from "../../src/core/settlements/corrections.ts";

const deal = { clientId: "client", contractId: "deal", currency: "EUR" };
const invoice = (id: string, date: string, totalMinor: string, extra: Partial<Extract<SettlementDocument, { kind: "invoice" }>> & { currency?: string; contractId?: string } = {}) => {
  const { currency, contractId, ...rest } = extra;
  return { kind: "invoice" as const, id, scope: { ...deal, ...currency ? { currency } : {}, ...contractId ? { contractId } : {} }, date, totalMinor, ...rest };
};
const payment = (id: string, date: string, allocations: { invoiceId: string; minor: string }[], advanceMinor = "0", feeMinor = "0",
  extra: Partial<Extract<SettlementDocument, { kind: "payment" }>> = {}) =>
  ({ kind: "payment" as const, id, ...deal, account: "acc", operationId: `op-${id}`, date, feeMinor, allocations, advanceMinor, ...extra });
const moves = (docs: SettlementDocument[]) => movesOf(docs).moves;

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
  const all = moves([invoice("a", "2026-10-31", "100000"), payment("p", "2026-11-05", plan.allocations, plan.advanceMinor),
    invoice("b", "2026-11-30", "50000"), offset]);
  assert.deepEqual([balancesOf(all), invoiceRestOf(all, "b"), advanceOf(all, deal)], [[{ ...deal, minor: "30000" }], 30000n, 0n]);
  assert.deepEqual(all.filter(row => row.kind === "offset").map(row => [row.id, row.invoiceId, row.minor]), [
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

test("отвязка платежа — проведение сторнирует каждое его движение датой и документом отвязки, исходные на месте", () => {
  const linked = payment("p", "2026-12-10", [{ invoiceId: "a", minor: "40000" }], "10000", "500");
  const docs = [invoice("a", "2026-12-01", "50000"), linked];
  const stored = movesOf(docs).moves.map(move => ({ ...move, base: move.id }));
  const after = [invoice("a", "2026-12-01", "50000"), { ...linked, unlinked: { id: "u", on: "2026-12-12" } }];
  const { moves: written } = postingOf(stored, movesOf(after).moves, "2026-12-20", retiredDocuments(after));
  assert.deepEqual(written.map(row => [row.kind, row.invoiceId, row.date, row.minor, row.reverses, row.document]), [
    ["payment", "a", "2026-12-12", "39500", '["payment","p",0]', "u"],
    ["fee", "a", "2026-12-12", "500", '["fee","p"]', "u"],
    ["advance", null, "2026-12-12", "10000", '["advance","p"]', "u"],
  ]);
  assert.deepEqual(checkRegister([...stored, ...written], movesOf(after).moves).ok, true);
});

test("прежняя связь банковской сверки: оплата и комиссия операции", () => {
  assert.deepEqual(movesOf([invoice("imported:a:2026:5", "2026-10-31", "717500"), { kind: "legacy_payment", account: "acc", operationId: "op",
    invoiceId: "imported:a:2026:5", date: "2026-11-02", netMinor: "717000", feeMinor: "500" }]).moves.slice(1).map(row => [row.id, row.kind, row.minor, row.document]), [
    ['["payment","acc","op"]', "payment", "-717000", '["bank","acc","op"]'],
    ['["fee","acc","op"]', "fee", "-500", '["bank","acc","op"]'],
  ]);
});

/** The register as automatic posting leaves it after each state of the documents. */
function postAll(states: SettlementDocument[][], on = "2026-12-20") {
  let stored: StoredMove[] = [];
  for (const docs of states) stored = [...stored, ...postingOf(stored, movesOf(docs).moves, on, retiredDocuments(docs)).moves];
  return stored;
}
const rests = (stored: StoredMove[], ids: string[]) => ids.map(id => invoiceRestOf(stored, id).toString());

test("версия 1 оплачена 90,00, версия 2 на 45,00: счёт версии 2 оплачен, аванс 45,00, сверено без исправления", () => {
  const v1 = invoice("v1", "2026-12-01", "9000");
  const paid = payment("p", "2026-12-02", [{ invoiceId: "v1", minor: "9000" }]);
  const replaced = [{ ...v1, voided: { id: "v2", on: "2026-12-03" }, replacedBy: "v2" }, invoice("v2", "2026-12-03", "4500"), paid];
  const stored = postAll([[v1, paid], replaced]);
  assert.deepEqual([rests(stored, ["v1", "v2"]), balancesOf(stored), advanceOf(stored, deal)], [["0", "0"], [{ ...deal, minor: "-4500" }], 4500n]);
  assert.deepEqual(checkRegister(stored, movesOf(replaced).moves), { ok: true, missing: [], extra: [], changed: [], negative: [] });
  assert.deepEqual(stored.slice(2).map(row => [row.kind, row.invoiceId, row.date, row.minor, row.reverses !== null]), [
    ["void", "v1", "2026-12-03", "-9000", true], ["invoice", "v2", "2026-12-03", "4500", false],
    ["payment", "v2", "2026-12-03", "-4500", false], ["advance", null, "2026-12-03", "-4500", false],
    ["payment", "v1", "2026-12-03", "9000", true],
  ]);
});

test("три версии месяца с оплатами по версиям 1 и 2: долг верный, сверено сразу, отрицательных остатков нет", () => {
  const v1 = invoice("v1", "2026-12-01", "10000");
  const p1 = payment("p1", "2026-12-02", [{ invoiceId: "v1", minor: "5000" }]);
  const v2 = invoice("v2", "2026-12-05", "12000");
  const p2 = payment("p2", "2026-12-06", [{ invoiceId: "v2", minor: "2000" }]);
  const v3 = invoice("v3", "2026-12-08", "11000");
  const second = [{ ...v1, voided: { id: "v2", on: "2026-12-05" }, replacedBy: "v2" }, v2, p1];
  const third = [{ ...v1, voided: { id: "v2", on: "2026-12-05" }, replacedBy: "v2" }, { ...v2, voided: { id: "v3", on: "2026-12-08" }, replacedBy: "v3" },
    v3, p1, p2];
  const stored = postAll([[v1, p1], second, [...second, p2], third]);
  assert.deepEqual([rests(stored, ["v1", "v2", "v3"]), balancesOf(stored)], [["0", "0", "4000"], [{ ...deal, minor: "4000" }]]);
  assert.deepEqual(checkRegister(stored, movesOf(third).moves), { ok: true, missing: [], extra: [], changed: [], negative: [] });
});

test("счёт 700,00 оплачен клиентом 1, архив перенесён на договор клиента 2: после исправления счёт и оплата вместе у клиента 2; архив снят — «без договора»", () => {
  const scope2 = { clientId: "client2", contractId: "deal2", currency: "EUR" };
  const moved = (scope: typeof scope2 | null) => ({ kind: "invoice" as const, id: "m3", scope, date: "2026-03-31", totalMinor: "70000" });
  const p = payment("p", "2026-04-10", [{ invoiceId: "m3", minor: "70000" }]);
  const other = { kind: "invoice" as const, id: "b", scope: scope2, date: "2026-05-01", totalMinor: "50000" };
  const before = postAll([[moved(deal), p, other]]);
  const after = [moved(scope2), p, other];
  // The invoice changed: posting waits for the owner; the payment waits with it.
  assert.deepEqual(postingOf(before, movesOf(after).moves, "2026-12-20").moves, []);
  const fixed = [...before, ...correctionsOf(before, movesOf(after).moves, "2026-12-20", "repair").moves];
  assert.deepEqual(balancesOf(fixed), [{ ...deal, minor: "0" }, { ...scope2, minor: "50000" }]);
  assert.deepEqual([advanceOf(fixed, deal), invoiceRestOf(fixed, "m3"), invoiceRestOf(fixed, "b")], [0n, 0n, 50000n]);
  assert.deepEqual(checkRegister(fixed, movesOf(after).moves).ok, true);
  const unbound = [moved(null), p, other];
  const result = movesOf(unbound);
  assert.deepEqual(result.unassigned, ["p"]);
  const cleared = [...fixed, ...correctionsOf(fixed, result.moves, "2026-12-21", "repair-2").moves];
  assert.deepEqual([balancesOf(cleared), checkRegister(cleared, result.moves).ok], [[{ ...deal, minor: "0" }, { ...scope2, minor: "50000" }], true]);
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

test("явное распределение главнее порядка по датам: перенесённая с прежней версии оплата не вытесняет явную на действующий счёт", () => {
  // v1 90,00 paid by p1 (10.12); v2 45,00 issued 12.12; p2 (15.12) the owner put on v2 explicitly, 45,00.
  const v1 = invoice("v1", "2026-12-01", "9000", { voided: { id: "v2", on: "2026-12-12" }, replacedBy: "v2" });
  const v2 = invoice("v2", "2026-12-12", "4500");
  const p1 = payment("p1", "2026-12-10", [{ invoiceId: "v1", minor: "9000" }]);
  const p2 = payment("p2", "2026-12-15", [{ invoiceId: "v2", minor: "4500" }]);
  const result = movesOf([v1, v2, p1, p2]);
  assert.deepEqual(result.moves.filter(move => move.kind === "payment" || move.kind === "advance").map(move => [move.id, move.invoiceId, move.minor]), [
    ['["advance","p1"]', null, "-9000"],
    ['["payment","p2",0]', "v2", "-4500"],
  ]);
  assert.deepEqual(result.overbooked, []);
});

test("конфликт явных распределений (больше итога счёта): автоматически ничего не перераспределяется, страж показывает, исправление по подтверждению", () => {
  const x = invoice("x", "2026-12-01", "10000");
  const later = payment("p-later", "2026-12-10", [{ invoiceId: "x", minor: "10000" }]);
  const stored: StoredMove[] = movesOf([x, later]).moves.map(move => ({ ...move, base: move.id }));
  // A link made elsewhere (the earlier bank reconciliation) dated earlier, explicitly on x too.
  const earlier = { kind: "legacy_payment" as const, account: "acc", operationId: "r0", invoiceId: "x", date: "2026-12-05", netMinor: "10000", feeMinor: "0" };
  const result = movesOf([x, later, earlier]);
  assert.deepEqual(result.overbooked, ["x"]);
  const posted = postingOf(stored, result.moves, "2026-12-20", new Map(), new Set(result.overbooked));
  assert.deepEqual(posted.moves, []);
  const check = checkRegister(stored, result.moves);
  assert.deepEqual([check.ok, check.negative], [false, []]);
  // The owner's correction: the earlier receipt takes x by date, the later one becomes the advance.
  const fixed = [...stored, ...correctionsOf(stored, result.moves, "2026-12-20", "repair").moves];
  assert.deepEqual(checkRegister(fixed, result.moves).ok, true);
  assert.deepEqual(balancesOf(fixed), [{ ...deal, minor: "-10000" }]);
});

test("частичное исправление счёта 7 856,00 на −1 000,00: долг 6 856,00; оплаченный полностью до исправления — аванс 1 000,00", () => {
  const corrected = invoice("x", "2026-12-01", "785600", { corrections: [{ id: "r1", on: "2026-12-15", minor: "-100000" }] });
  assert.deepEqual(balancesOf(moves([corrected])), [{ ...deal, minor: "685600" }]);
  assert.deepEqual(moves([corrected]).map(move => [move.id, move.kind, move.date, move.minor]), [
    ['["invoice","x"]', "invoice", "2026-12-01", "785600"],
    ['["rectification","x","r1"]', "rectification", "2026-12-15", "-100000"],
  ]);
  const paid = payment("p", "2026-12-10", [{ invoiceId: "x", minor: "785600" }]);
  const result = moves([corrected, paid]);
  assert.deepEqual(result.filter(move => move.kind === "payment" || move.kind === "advance").map(move => [move.kind, move.minor]),
    [["payment", "-685600"], ["advance", "-100000"]]);
  assert.equal(invoiceRestOf(result, "x"), 0n);
  // Voided after the correction: the void takes back what is left, not the original total.
  const voided = invoice("x", "2026-12-01", "785600", { corrections: [{ id: "r1", on: "2026-12-15", minor: "-100000" }],
    voided: { id: "v", on: "2026-12-20" } });
  assert.deepEqual(balancesOf(moves([voided])), [{ ...deal, minor: "0" }]);
});
