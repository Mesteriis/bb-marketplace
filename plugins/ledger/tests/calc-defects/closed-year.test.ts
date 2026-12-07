// Calculation defects found by the books (small slice 5): a closed year is never counted again by the new rules — its
// figures stay as they were fixed (here: as an earlier version fixed them, the fee taken off the income); where today's
// rules give other figures, a note says so beside them and nothing is applied: «Открыть год заново» takes them.
// Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("закрытый 2026: цифры, зафиксированные прежней версией, не меняются; заметка «по действующему правилу было бы …»", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-12-20", amount: "7734.00" }], "2027-02-02T10:00:00Z");
  await s.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Real 1, València" });
  const invoice = await s.issue("2026-12-05", [{ description: "Consultoría", minor: "640000", vat: "domestic", rate: "21" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }], "1000");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), closed: true });
  const fixedNow = await s.call("irpf.annual", { year: 2026 });
  // Closed with this version: today's rules give the same figures — no note.
  assert.deepEqual([fixedNow.incomeMinor, fixedNow.expensesMinor, fixedNow.notes.some((note: string) => note.startsWith("По действующему правилу"))],
    ["640000", "1000", false]);
  // As if an earlier version had fixed it: income 6 391,74 and no expense (the fee taken off the income, item 1 of the books).
  const db = s.bb.storage.database() as unknown as { prepare(sql: string): { get(...args: unknown[]): any; run(...args: unknown[]): unknown } };
  const body = JSON.parse(db.prepare("SELECT body FROM ledger_irpf_closed_years WHERE year = 2026").get().body);
  body.view = { ...body.view, incomeMinor: "639174", expensesMinor: "0" };
  db.prepare("UPDATE ledger_irpf_closed_years SET body = ? WHERE year = 2026").run(JSON.stringify(body));
  const closed = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual([closed.incomeMinor, closed.expensesMinor, closed.resultMinor], ["639174", "0", fixedNow.resultMinor]);
  assert.deepEqual(closed.notes.filter((note: string) => note.startsWith("По действующему правилу")),
    ["По действующему правилу было бы: доход 6 400,00 €, расходы 10,00 €, результат 38,20 € — год закрыт и не пересчитывается. "
      + "Применить — «Открыть год заново»."]);
});
