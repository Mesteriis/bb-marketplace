// The neighbours of a «Работа и счета» sub-page in the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3b): «Месяц договора», «Счета» and «Расходы и компенсации» in a
// short form, each from the month's own read. Sums in different currencies are never added.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OverviewSummary } from "../../src/core/workspace/overview.ts";
import { nearExpenses, nearInvoices, nearMonth } from "../../src/ui/overview/near-model.ts";

const nb = " ";
const summary = (over: Partial<OverviewSummary> = {}): OverviewSummary => ({
  currency: "EUR", contour: "autonomo",
  months: [{ id: "2026-10", receivedMinor: "0", spentMinor: "0" }, { id: "2026-11", receivedMinor: "549000", spentMinor: "134000" }],
  otherExpenses: [], bank: [], close: null, meetings: null, unassignedMeetings: null, general: null, invoicesToIssue: [],
  receivable: [{ currency: "EUR", minor: "780000", advanceMinor: "0" }], problems: [], ...over,
} as unknown as OverviewSummary);

test("«Месяц договора» beside: the month's receipts, its expenses and the difference", () => {
  assert.deepEqual(nearMonth(summary()), { value: `5${nb}490,00${nb}€`, tone: "neutral", note: "Поступления · ноябрь 2026",
    rows: [{ label: "Расходы", value: `1${nb}340,00${nb}€` }, { label: "Разница", value: `4${nb}150,00${nb}€` }] });
});

test("«Месяц договора» beside: receipts that wait for the bank's reconciliation and expenses in another currency are said, not added", () => {
  assert.deepEqual(nearMonth(summary({ bank: [{ month: "2026-10", count: 1, minor: "100" }, { month: "2026-11", count: 2, minor: "300000" }],
    otherExpenses: [{ currency: "USD", minor: "3000" }] })).rows, [
    { label: "Расходы", value: `1${nb}340,00${nb}€` }, { label: "Разница", value: `4${nb}150,00${nb}€` },
    { label: "Расходы в USD, не пересчитаны", value: `30,00${nb}$` }, { label: "Поступлений ждут сверки", value: "2" }]);
});

test("the month's money not read: «нет данных» and the reason, never a zero", () => {
  const broken = summary({ problems: [{ part: "money", message: "Поступления и расходы не прочитаны." }] });
  assert.deepEqual(nearMonth(broken), { value: "нет данных", tone: "neutral", note: "Поступления и расходы не прочитаны.", rows: [] });
  assert.deepEqual(nearExpenses(broken), { value: "нет данных", tone: "neutral", note: "Поступления и расходы не прочитаны.", rows: [] });
});

test("«Счета» beside: what the client owes on the contract and how many invoices wait", () => {
  assert.deepEqual(nearInvoices(summary(), { unpaid: 1, partial: 0 }), { value: `7${nb}800,00${nb}€`, tone: "neutral", note: "Долг клиента по договору",
    rows: [{ label: "Не оплачено счетов", value: "1" }, { label: "Оплачено частично", value: "0" }] });
});

test("«Счета» beside: an advance is named an advance; one not set off yet and a debt in another currency are lines of their own", () => {
  assert.deepEqual(nearInvoices(summary({ receivable: [{ currency: "EUR", minor: "-50000", advanceMinor: "50000" }, { currency: "USD", minor: "120000", advanceMinor: "0" }] })), {
    value: `500,00${nb}€`, tone: "neutral", note: "Аванс клиента по договору",
    rows: [{ label: "Аванс, не зачтённый в счёт", value: `500,00${nb}€` }, { label: "Долг в USD", value: `1${nb}200,00${nb}$` }] });
});

test("«Счета» beside: nothing owed is a zero in the contract's currency; the register not read or not reconciled is said", () => {
  assert.deepEqual(nearInvoices(summary({ receivable: [] })), { value: `0,00${nb}€`, tone: "neutral", note: "Долг клиента по договору", rows: [] });
  assert.deepEqual(nearInvoices(summary({ receivable: undefined })), { value: "нет данных", tone: "neutral", note: "Взаиморасчёты недоступны.", rows: [] });
  assert.equal(nearInvoices(summary({ receivableWarning: "Взаиморасчёты не сверены: исправление ждёт подтверждения." })).note,
    "Долг клиента по договору · Взаиморасчёты не сверены: исправление ждёт подтверждения.");
});

test("«Расходы и компенсации» beside: the month's expenses, what waits for compensation by currency, other currencies and unshared general expenses apart", () => {
  assert.deepEqual(nearExpenses(summary()), { value: `1${nb}340,00${nb}€`, tone: "neutral", note: "Расходы · ноябрь 2026", rows: [] });
  assert.deepEqual(nearExpenses(summary({
    compensation: { client: "Synthetic Corp", due: [{ currency: "EUR", minor: "12000" }, { currency: "USD", minor: "4500" }] },
    otherExpenses: [{ currency: "USD", minor: "3000" }], general: { minor: "20000", included: false },
  })).rows, [
    { label: "К компенсации, EUR", value: `120,00${nb}€` }, { label: "К компенсации, USD", value: `45,00${nb}$` },
    { label: "Расходы в USD, не пересчитаны", value: `30,00${nb}$` }, { label: "Общие расходы, не распределены", value: `200,00${nb}€` }]);
  assert.deepEqual(nearExpenses(summary({ compensation: { client: "Synthetic Corp", due: [{ currency: "EUR", minor: "12000" }] } })).rows,
    [{ label: "К компенсации", value: `120,00${nb}€` }]);
});
