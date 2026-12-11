import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CompensationError, closeCandidates, compensationTotals, effectiveCompensation, requestCompensation,
  revertCompensation, settleCompensation, withdrawCompensation, type CompensationMark,
} from "../../src/core/expenses/compensation.ts";

const none = { state: "none" } as const;
const due = { state: "due", clientId: "client-k" } as const;
const invoice = { contractId: "contract-k", month: "2026-10" } as const;

test("компенсация: «к компенсации» требует только клиента и ставится трате без оригинала и выписки", () => {
  assert.deepEqual(requestCompensation(none, "client-k"), { state: "due", clientId: "client-k" });
  assert.deepEqual(requestCompensation(due, "client-m"), { state: "due", clientId: "client-m" });
  assert.deepEqual(settleCompensation(due, { way: "separate", on: "2026-11-02" }),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-02" });
  assert.deepEqual(settleCompensation(due, { way: "separate", on: "2026-11-02", receipt: { account: "acc", operationId: "op-1" } }),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-02", receipt: { account: "acc", operationId: "op-1" } });
});

test("компенсация: трата в расчёте — «в счёте», оплата счёта по сверке делает её «компенсировано» сама", () => {
  const claim = { invoice, clientId: "client-k", paidOn: null };
  assert.deepEqual(effectiveCompensation(due, claim), { state: "invoiced", clientId: "client-k", invoice });
  assert.deepEqual(effectiveCompensation(none, claim), { state: "invoiced", clientId: "client-k", invoice });
  assert.deepEqual(effectiveCompensation(due, { ...claim, paidOn: "2026-11-20" }),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-20", invoice, automatic: true });
  assert.deepEqual(effectiveCompensation(due, null), due);
  const manual = { state: "settled", clientId: "client-k", settledOn: "2026-11-05" } as const;
  assert.deepEqual(effectiveCompensation(manual, claim),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-05", invoice, automatic: false });
});

test("компенсация: «Вернуть» снимает один шаг, трату в расчёте снять с компенсации нельзя", () => {
  const settled = { state: "settled", clientId: "client-k", settledOn: "2026-11-05", automatic: false } as const;
  assert.deepEqual(revertCompensation(settled), due);
  assert.deepEqual(revertCompensation(due), none);
  assert.deepEqual(withdrawCompensation(due), none);
  const invoiced = { state: "invoiced", clientId: "client-k", invoice } as const;
  assert.throws(() => revertCompensation(invoiced), { message: "Трата вошла в расчёт месяца: отметку не вернуть." });
  assert.throws(() => withdrawCompensation(invoiced), CompensationError);
  assert.throws(() => revertCompensation({ ...settled, invoice, automatic: true }),
    { message: "Компенсация подтверждена оплатой счёта по сверке." });
  assert.throws(() => settleCompensation(none, { way: "separate", on: "2026-11-05" }), { message: "Сначала отметьте трату к компенсации." });
  assert.throws(() => requestCompensation(invoiced, "client-m"), CompensationError);
});

test("итоги: общая трата 180,00 € клиенту К — к компенсации, затем компенсировано", () => {
  const item = (compensation: CompensationMark) => ({ minor: "18000", currency: "EUR", compensation });
  assert.deepEqual(compensationTotals([item(due)], 2026),
    [{ clientId: "client-k", currency: "EUR", dueMinor: "18000", settledMinor: "0" }]);
  const settled = settleCompensation(due, { way: "separate", on: "2026-11-30" });
  assert.deepEqual(compensationTotals([item(effectiveCompensation(settled, null))], 2026),
    [{ clientId: "client-k", currency: "EUR", dueMinor: "0", settledMinor: "18000" }]);
  assert.deepEqual(compensationTotals([item(effectiveCompensation(settled, null))], 2025), []);
});

test("итоги: разные валюты не складываются, «в счёте» входит в «к компенсации»", () => {
  const rows = [
    { minor: "45000", currency: "EUR", compensation: due },
    { minor: "24000", currency: "EUR", compensation: { state: "invoiced", clientId: "client-k", invoice } as const },
    { minor: "990000", currency: "RUB", compensation: due },
    { minor: "100", currency: "EUR", compensation: none },
    { minor: "500", currency: "USD", compensation: { state: "settled", clientId: "client-m", settledOn: "2026-02-01", automatic: false } as const },
  ];
  assert.deepEqual(compensationTotals(rows, 2026), [
    { clientId: "client-k", currency: "EUR", dueMinor: "69000", settledMinor: "0" },
    { clientId: "client-k", currency: "RUB", dueMinor: "990000", settledMinor: "0" },
    { clientId: "client-m", currency: "USD", dueMinor: "0", settledMinor: "500" },
  ]);
});

test("закрытие месяца предлагает траты клиента «к компенсации» с датой не позже конца месяца", () => {
  const rows = [
    { id: "oct-1", date: "2026-10-03", compensation: due },
    { id: "sep-1", date: "2026-09-30", compensation: due },
    { id: "nov-1", date: "2026-11-01", compensation: due },
    { id: "other", date: "2026-10-04", compensation: { state: "due", clientId: "client-m" } as const },
    { id: "billed", date: "2026-10-05", compensation: { state: "invoiced", clientId: "client-k", invoice } as const },
  ];
  assert.deepEqual(closeCandidates(rows, "client-k", "2026-10").map(row => row.id), ["sep-1", "oct-1"]);
});

// Review of small slice 19: an expense already in invoice X (its month's calculation) is reimbursed in X — another invoice Y
// is refused, not saved; X itself (or none, the held one) is accepted as before.
test("срез 19, хвост: трата вошла в счёт за 10.2026 — «в составе счёта» за 11.2026 отказ; тот же счёт или без счёта — как прежде", () => {
  const held = { contractId: "contract-k", month: "2026-10" };
  const invoiced = { state: "invoiced", clientId: "client-k", invoice: held } as const;
  assert.throws(() => settleCompensation(invoiced, { way: "invoice", on: "2026-11-05", invoice: { contractId: "contract-k", month: "2026-11" } }),
    { message: "Трата вошла в счёт за 10.2026: возмещение — в составе этого счёта." });
  assert.throws(() => settleCompensation(invoiced, { way: "invoice", on: "2026-11-05", invoice: { contractId: "contract-z", month: "2026-10" } }),
    { message: "Трата вошла в счёт за 10.2026: возмещение — в составе этого счёта." });
  assert.deepEqual(settleCompensation(invoiced, { way: "invoice", on: "2026-11-05", invoice: held }),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-05", invoice: held });
  assert.deepEqual(settleCompensation(invoiced, { way: "invoice", on: "2026-11-05" }),
    { state: "settled", clientId: "client-k", settledOn: "2026-11-05", invoice: held });
});
