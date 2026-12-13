// «Из чего складывается сумма» (docs/specs/2026-12-13-ui-breakdown-design.md): the rows under a figure of «Обзор». Every
// row is a sum the server answered; the screen adds nothing up.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Envelope, RegionCash } from "../../src/core/cashflow/contract.ts";
import { figureBreakdown } from "../../src/ui/overview/breakdown-model.ts";

const nb = " ";
const envelope = (id: Envelope["id"], title: string, minor: string | null, extra: Partial<Envelope> = {}): Envelope =>
  ({ id, title, currency: "EUR", minor, note: "", lines: [], target: null, review: null, incoming: false, ...extra });
const line = (account: string, title: string, minor: string | null, extra = {}) => ({
  account, title, currency: "EUR", minor, on: minor === null ? null : "2026-12-10", stale: false, debt: false, origin: null, ...extra });
const spain: RegionCash = {
  region: "ES", title: "Испания", currency: "EUR", note: null, totals: [],
  lines: [line("a", "BBVA •• 6789", "150000"), line("b", "Revolut •• 1332", "-2500", { debt: true }), line("c", "Наличные", null)],
  envelopes: [
    envelope("accounts", "На счетах", "147500"),
    envelope("taxes", "Налоги", "30000", { lines: [{ label: "Начислено за IV квартал на сегодня, срок 20.01.2027", minor: "20000" }, { label: "IVA 303: IV квартал", minor: "10000" }] }),
    envelope("social", "Соцстрах", null),
    envelope("subscriptions", "Подписки", "4500", { lines: [{ label: "Личные", minor: "1500" }, { label: "Autónomo", minor: "3000" }] }),
    envelope("receivable", "Ожидаемые поступления по счетам", "80000", { incoming: true, lines: [{ label: "Synthetic Client", minor: "80000" }] }),
    envelope("free", "Свободно", "113000"),
  ],
};

test("«Свободно»: the money on the accounts less each reserve, a reserve without data named as not subtracted", () => {
  assert.deepEqual(figureBreakdown(spain, "free"), {
    rows: [
      { label: "На счетах", value: `1${nb}475,00${nb}€`, sign: "", depth: 0 },
      { label: "Налоги", value: `300,00${nb}€`, sign: "−", depth: 0 },
      { label: "Соцстрах", value: "нет данных — не вычтено", sign: "−", depth: 0 },
      { label: "Подписки", value: `45,00${nb}€`, sign: "−", depth: 0 },
    ],
    total: { label: "Свободно", value: `1${nb}130,00${nb}€` },
  });
});

test("«На счетах»: each account with its balance, a debt with its sign, an account without a statement", () => {
  assert.deepEqual(figureBreakdown(spain, "accounts"), {
    rows: [
      { label: "BBVA •• 6789", value: `1${nb}500,00${nb}€`, sign: "", depth: 0 },
      { label: "Revolut •• 1332", value: `−25,00${nb}€`, sign: "", depth: 0 },
      { label: "Наличные", value: "нет данных", sign: "", depth: 0 },
    ],
    total: { label: "На счетах", value: `1${nb}475,00${nb}€` },
  });
});

test("«Резервы и обязательства»: each reserve with its own lines under it", () => {
  assert.deepEqual(figureBreakdown(spain, "reserves").rows, [
    { label: "Налоги", value: `300,00${nb}€`, sign: "", depth: 0 },
    { label: "Начислено за IV квартал на сегодня, срок 20.01.2027", value: `200,00${nb}€`, sign: "", depth: 1 },
    { label: "IVA 303: IV квартал", value: `100,00${nb}€`, sign: "", depth: 1 },
    { label: "Соцстрах", value: "нет данных", sign: "", depth: 0 },
    { label: "Подписки", value: `45,00${nb}€`, sign: "", depth: 0 },
    { label: "Личные", value: `15,00${nb}€`, sign: "", depth: 1 },
    { label: "Autónomo", value: `30,00${nb}€`, sign: "", depth: 1 },
  ]);
  assert.equal(figureBreakdown(spain, "reserves").total, null);
});

test("«Ожидается по счетам»: the clients that owe; nothing owed — no rows", () => {
  assert.deepEqual(figureBreakdown(spain, "expected"), {
    rows: [{ label: "Synthetic Client", value: `800,00${nb}€`, sign: "", depth: 0 }],
    total: { label: "Ожидаемые поступления по счетам", value: `800,00${nb}€` },
  });
  assert.deepEqual(figureBreakdown({ ...spain, envelopes: spain.envelopes.filter(row => row.id !== "receivable") }, "expected"), { rows: [], total: null });
});

test("an account in another currency is listed apart: it is not part of the total", () => {
  const dollars = { ...line("d", "Revolut USD", "30000"), currency: "USD" };
  const result = figureBreakdown({ ...spain, lines: [spain.lines[0], dollars] }, "accounts");
  assert.deepEqual(result.rows, [
    { label: "BBVA •• 6789", value: `1${nb}500,00${nb}€`, sign: "", depth: 0 },
    { label: "Revolut USD — не входит в итог, другая валюта", value: `300,00${nb}$`, sign: "", depth: 0, apart: true },
  ]);
  assert.deepEqual(result.total, { label: "На счетах", value: `1${nb}475,00${nb}€` });
});

test("«Все»: roubles go into the total at the rate, other currencies stay apart; the total says it is an equivalent", () => {
  const all: RegionCash = { ...spain, title: "Все", lines: [spain.lines[0], { ...line("r", "Т-Банк", "5000000"), currency: "RUB" }, { ...line("d", "Revolut USD", "30000"), currency: "USD" }] };
  const result = figureBreakdown(all, "accounts", { equivalent: true });
  assert.deepEqual(result.rows.map(row => [row.label, row.value, row.apart ?? false]), [
    ["BBVA •• 6789", `1${nb}500,00${nb}€`, false],
    ["Т-Банк", `50${nb}000,00${nb}₽`, false],
    ["Revolut USD — не входит в итог, другая валюта", `300,00${nb}$`, true],
  ]);
  assert.deepEqual(result.total, { label: "На счетах, в эквиваленте по курсу ЦБ РФ", value: `1${nb}475,00${nb}€` });
});

test("«Все» without a rate: a reserve is not counted at all — not «не вычтено»", () => {
  const noRate: RegionCash = { ...spain, envelopes: spain.envelopes.map(row => ({ ...row, minor: null })) };
  assert.deepEqual(figureBreakdown(noRate, "free", { equivalent: true }).rows.map(row => row.value), ["нет данных", "нет данных", "нет данных", "нет данных"]);
});
