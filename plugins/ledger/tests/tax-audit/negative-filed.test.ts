// Tax audit of 10.12.2026, item 4 (AEAT instructions of model 130: casilla 05 — the sum of the positive casillas 07 of the
// earlier quarters; 13 — the reduction; 15 — the earlier negative 19 not deducted, up to 14; 19 = 14 − 15). Normal direct
// estimation, no withholdings, reduction 100 €: I — profit 300 €, 07 = 60 €, 19 = 60 − 100 = −40 €; to the half-year profit
// 1 000 €: II — 04 = 200, 05 = 60, 07 = 140, 14 = 40, 15 = 40, 19 = 0. The filed result of I (−40 €) entered in the archive
// must not change II. The function `cashflow.view` counts the forecast of 130 with. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { yearTaxTarget, type CashOperation } from "../../src/core/cashflow/tax.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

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

// The owner's way (the coordinator's follow-up): the 130 of the I quarter in the AEAT archive, its result −40 € entered by
// «Подано» (`spainTax.recordFiled`), «Кешфлоу» read by `cashflow.view`. Devengo, invoices of 300 € (10.02) and 700 € (10.05).
test("аудит, п. 4, путь владельца через RPC: результат I квартала −40 € внесён в архив — II квартал в cashflow.view 0 € (до правки 60 €)", async t => {
  const s = await settlementStand(t, [], "2026-02-10T10:00:00Z");
  await s.call("taxPlanning.saveProfile", { id: "irpf", taxpayerId: "biz", startsOn: "2025-01-01", endsBefore: null,
    regime: { territory: "common", rule: "irpf-direct", method: "normal", activity: "professional" }, verification: null });
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual", previousNet: { kind: "none" } });
  await s.issue("2026-02-10", [{ description: "Работы I квартала", minor: "30000" }]);
  await s.travel("2026-04-15");
  await s.call("taxArchive.add", { kind: "period", id: "per-1t", taxpayerId: "biz", year: 2026, code: "1T" });
  await s.call("taxArchive.add", { kind: "document", id: "doc-130", periodId: "per-1t", name: "130.pdf", contentType: "application/pdf", issuedOn: "2026-04-15",
    contentBase64: Buffer.from("%PDF-130").toString("base64") });
  await s.call("taxArchive.add", { kind: "declaration", id: "dec-130", periodId: "per-1t", documentId: "doc-130", model: "130", formVersion: "2026", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await s.call("spainTax.recordFiled", { declarationId: "dec-130", resultMinor: "-4000", pendingMinor: "0" });
  await s.travel("2026-05-10");
  await s.issue("2026-05-10", [{ description: "Работы II квартала", minor: "70000" }]);
  await s.travel("2026-07-05");
  const quarters = (await s.call<CashflowView>("cashflow.view")).taxTarget.quarters;
  assert.deepEqual([quarters[0].filedMinor, quarters[1].accruedMinor], ["0", "0"]);
});
