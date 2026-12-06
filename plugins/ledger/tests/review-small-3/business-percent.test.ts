// Small slice 3, item 1 (review of K2a, a defect of the installed version): spainTax.invoices failed its output check when an
// expense had a share of business use (or a date of receipt): «Unrecognized key: "businessPercent"» in `rows[].vat`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("расход с долей делового использования и датой получения: spainTax.invoices отвечает и показывает эти сведения", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "car-1", supplier: "Autos Sintéticos SL", category: "equipment",
    date: "2026-11-10", minor: "121000", currency: "EUR", basis: "Factura", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", businessPercent: 50,
      receivedOn: "2026-11-12" } } });
  const { rows } = await call("spainTax.invoices", { year: 2026 });
  assert.deepEqual(rows.map((row: any) => [row.expenseId, row.vat]), [["car-1",
    { baseMinor: "100000", rate: "21", vatMinor: "21000", receivedOn: "2026-11-12", businessPercent: 50 }]]);
});
