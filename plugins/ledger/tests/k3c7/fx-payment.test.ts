// K3c-7, finding 3 of K3c-3.1's review: by devengo a payment of an invoice in another currency to a client outside the EU
// adds «Курсовая разница» to the income of its day (core/irpf/fx-income.ts) — its binding changes a filed 130 by devengo too.
// A payment of an invoice in EUR does not. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { fxStand } from "../fx-income/fixture.ts";
import { settlementStand } from "../settlements/fixture.ts";

/**
 * The 130 of the IV quarter in the archive while the quarter runs: since K3d-6b only an earlier build let one in — loaded
 * after the quarter, its record dated on `day` as that build wrote it, the clock back on `day` (tails of K3, move 1).
 */
type Stand = { call: (method: string, input?: object) => Promise<any>; travel(day: string): Promise<void>; bb: { storage: { database(): unknown } } };
const archive130 = async (s: Stand, day: string) => {
  await s.travel("2027-01-02");
  for (const record of [
    { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" },
    { kind: "document", id: "f4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null },
    { kind: "declaration", id: "d4", periodId: "p4", model: "130", formVersion: "2026", documentId: "f4", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
  (s.bb.storage.database() as { exec(sql: string): void }).exec(`UPDATE ledger_tax_archive SET recorded_at='${day}T10:00:00.000Z' WHERE period_id='p4' OR id='p4'`);
  await s.travel(day);
};
const lines = (s: { bb: { storage: { database(): unknown } } }) => dryLines(s.bb.storage.database() as any).filter(row => row.action === "payment.bind").map(row => row.text);

test("начисление, счёт в USD клиенту вне ЕС, поданная 130 за IV — привязка оплаты 20.11 «отказал бы» (поздняя запись): курсовая разница — доход дня оплаты", async t => {
  const s = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3300.00" }], "2026-11-25T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const invoice = await s.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }]);
  await s.call("spainTax.setSaleRate", { invoiceId: invoice.id, rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" });
  await archive130(s, "2026-11-25");
  const input = { operation: { account: s.account, id: "r1" }, ...s.scope, feeMinor: "0", coveredMinor: "360000", allocations: [{ invoiceId: invoice.id, minor: "360000" }] };
  await s.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: (await s.call("settlements.previewPayment", input)).token });
  assert.deepEqual(lines(s), ["IV квартал 2026 подан (130): привязка оплаты датой 20.11.2026 записывается поздней записью в открытом периоде (с 01.01.2027) с отметкой своего квартала."]);
});

test("начисление, счёт в EUR, поданная 130 за IV — привязка оплаты строки не даёт: доход держит счёт", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-11-20", amount: "1210.00" }], "2026-11-03T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const invoice = await s.issue("2026-11-03", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-11-25");
  await archive130(s, "2026-11-25");
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  assert.deepEqual(lines(s), []);
});

test("п. 4 проверки: счёт в USD клиенту вне ЕС без курса владельца — курсовой разницы нет, строки нет", async t => {
  const s = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3300.00" }], "2026-11-25T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const invoice = await s.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }]);
  await archive130(s, "2026-11-25");
  const input = { operation: { account: s.account, id: "r1" }, ...s.scope, feeMinor: "0", coveredMinor: "360000", allocations: [{ invoiceId: invoice.id, minor: "360000" }] };
  await s.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: (await s.call("settlements.previewPayment", input)).token });
  assert.deepEqual(lines(s), []);
});
