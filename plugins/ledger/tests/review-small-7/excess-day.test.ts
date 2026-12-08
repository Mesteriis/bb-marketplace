// Small slice 7, item 5 (review of small slice 6, finding 1): the settlements screen says the client's unallocated money
// under the criterion of the current year — the plugin's day (Madrid), not UTC. At 31.12.2026 23:30Z it is already
// 01.01.2027 in Madrid: the criterion of 2027 (accrual) is read. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };

test("31.12.2026 23:30Z — в Мадриде уже 2027: заметка на экране расчётов по критерию 2027 (начисление)", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "1500.00" }], "2026-12-31T23:30:00Z");
  await s.call("registry.update", spanish);
  await s.call("irpf.saveSettings", { ...defaultSettings(2027), incomeCriterion: "accrual" });
  const invoice = await s.issue("2026-12-04", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "21" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  // Was: read by UTC — 2026, cash criterion, no `accrual`.
  assert.deepEqual((await s.call("settlements.check")).clientExcess, [{ contractId: "deal", currency: "EUR", minor: "29000", domestic: true, accrual: true }]);
});
