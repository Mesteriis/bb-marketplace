// Tax audit, calendar (RIRPF art. 62.2): splitting model 100 into 60 % and 40 % (by 5 November) is the taxpayer's choice
// on filing in time. Not set — the budget keeps 60/40 as before and says so; «целиком» — the whole sum by the campaign's end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { annualObligation } from "../../src/core/budget/mandatory.ts";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

test("T: 1 000 € по модели 100 за 2026 — не задано: 600 € к 30.06.2027 и 400 € к 05.11.2027; «целиком» — 1 000 € к 30.06.2027", () => {
  const split = annualObligation(2026, "100000", null)!;
  assert.deepEqual(split.instalments.map(row => [row.dueOn, row.minor]), [["2027-06-30", "60000"], ["2027-11-05", "40000"]]);
  assert.match(split.note ?? "", /60\/40 по умолчанию: ст\. 62\.2 RIRPF — выбор при подаче/u);
  const whole = annualObligation(2026, "100000", "whole")!;
  assert.deepEqual([whole.instalments.map(row => [row.dueOn, row.minor]), whole.labels], [[["2027-06-30", "100000"]], ["Модель 100 за 2026 · целиком"]]);
  assert.equal(annualObligation(2026, "100000", "split")!.note, null);
  // 05.11.2028 is a Sunday: the second instalment of 2027 is due on Monday 06.11.2028.
  assert.equal(annualObligation(2027, "100000", "split")!.instalments[1].dueOn, "2028-11-06");
});

test("RPC: «Оплата модели 100 — целиком» в «Решениях года» — в бюджете июня 2027 одна строка на всю сумму", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = any>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [] });
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  const june = async () => (await call<BudgetMonthView>("budget.month", { month: "2027-06" })).ES.mandatory.rows.filter(row => row.key.startsWith("100"))
    .map(row => [row.key, row.minor]);
  assert.deepEqual(await june(), [["100:2026:1", "307755"]]);
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", annualPayment: "whole" });
  assert.deepEqual(await june(), [["100:2026:1", "512925"]]);
});
