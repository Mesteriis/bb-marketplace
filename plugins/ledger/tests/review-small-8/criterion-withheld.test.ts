// Small slice 8, item 4 (review of K2b stage 3, finding 3): devengo → cash, an invoice with the client's IRPF retention
// issued in 2026 and paid in 2027. The books' column «Удержано IRPF» follows the income — the retention shows in both
// years, as the income does. Said in the same note of art. 7.4, with its sum; model 100's withholding is the owner's line
// (0 in both years) and no figure changes. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Sintética 2, 46002 València" };
const retained = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" };

// Old tails of the tax audit, move 3: art. 7.4 RIRPF — counted by devengo in 2026, the invoice is no income of 2027 by
// cash; its retention goes with the income, in 2026.
test("начисление → касса, удержание 150,00: доход и удержание — один раз, в 2026; заметка ст. 7.4 так и говорит; модель 100 — удержание 0 в обоих", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2027-01-20", amount: "1060.00" }], "2026-12-01T10:00:00Z");
  const { call } = stand;
  await call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  await call("irpf.saveSettings", { ...defaultSettings(2027), incomeCriterion: "cash" });
  await call("registry.update", spanish);
  await call("registry.update", retained);
  const a = await stand.issue("2026-12-01", [{ description: "Работы A", minor: "100000", vat: "domestic", rate: "21" }]);
  await stand.travel("2027-01-20");
  await stand.pay("r1", [{ invoiceId: a.id, minor: "106000" }]);
  await stand.travel("2027-02-10");
  const note = "При смене критерия счёт № DEAL/2026/1 (01.12.2026, 1 000,00 €) учтён один раз — в 2026 по начислению; оплата в 2027 (по кассе) "
    + "доходом не считается; удержание IRPF 150,00 € — в 2026, с доходом — ст. 7.4 RIRPF.";
  for (const year of [2026, 2027]) {
    const annual = await call("irpf.annual", { year });
    const line = annual.lines.find((row: { key: string }) => row.key === "withholding");
    // Was: the note without the retention.
    assert.deepEqual([line?.minor ?? annual.withholdingMinor, annual.notes.filter((row: string) => row.startsWith("При смене критерия"))], ["0", [note]], String(year));
  }
});
