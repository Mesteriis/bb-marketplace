// Tax audit of 10.12.2026, item 4 (AEAT instructions of model 130: casilla 05 — the sum of the positive casillas 07 of the
// earlier quarters; 13 — the reduction; 15 — the earlier negative 19 not deducted, up to 14; 19 = 14 − 15). Normal direct
// estimation, no withholdings, reduction 100 €: I — profit 300 €, 07 = 60 €, 19 = 60 − 100 = −40 €; to the half-year profit
// 1 000 €: II — 04 = 200, 05 = 60, 07 = 140, 14 = 40, 15 = 40, 19 = 0. The filed result of I (−40 €) entered in the archive
// must not change II. The function `cashflow.view` counts the forecast of 130 with. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { yearTaxTarget, type CashOperation } from "../../src/core/cashflow/tax.ts";

const regime = { method: "normal" as const, activity: "professional" as const, startsOn: "2025-01-01", source: "Синтетика", confirmed: true };
const receipt = (id: string, date: string, minor: string): CashOperation => ({ account: "biz", id, date, minor, currency: "EUR",
  description: `Transferencia ${id}`, accountTitle: "BBVA", region: "ES", sphere: "business", category: null, source: "owner", invoice: { id },
  expense: null, subscription: null });
const operations = [receipt("q1", "2026-02-10", "30000"), receipt("q2", "2026-05-10", "70000")];
const second = (declarations: { id: string; model: string; year: number; quarter: number; resultMinor?: string }[]) => yearTaxTarget({ today: "2026-07-05",
  operations, subscriptions: new Map(), archivePayments: [], archiveDeclarations: declarations, regime,
  advanceFacts: new Map([[2026, { previousNet: { kind: "none" } }]]) }).quarters[1].estimateMinor;

test("аудит, п. 4: II квартал без декларации I — 0 €", () => {
  assert.equal(second([]), "0");
});

test("аудит, п. 4: поданная 130 за I квартал с результатом −40 € — II квартал по-прежнему 0 € (графа 05 = 60, графа 15 = 40)", () => {
  assert.equal(second([{ id: "d1", model: "130", year: 2026, quarter: 1, resultMinor: "-4000" }]), "0");
});
