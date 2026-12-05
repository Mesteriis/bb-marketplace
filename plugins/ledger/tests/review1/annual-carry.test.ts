// Review 1, finding 6: an unpaid model 100 instalment does not vanish when the next year begins.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

test("модель 100 за 2026 (5 129,25 €) не оплачена: в январе 2028 оба взноса просрочены в бюджете месяца", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2028-01-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  await call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [] });
  await call("irpf.saveFiling", { year: 2026, filing: "joint" });
  assert.equal((await call<{ resultMinor: string }>("irpf.annual", { year: 2026 })).resultMinor, "512925");
  const january = await call<BudgetMonthView>("budget.month", { month: "2028-01" });
  assert.deepEqual(january.ES.mandatory.rows.filter(row => row.key.startsWith("100:2026")).map(row => [row.key, row.minor, row.status]),
    [["100:2026:1", "307755", "overdue"], ["100:2026:2", "205170", "overdue"]]);
});
