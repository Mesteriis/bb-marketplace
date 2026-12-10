// The tax audit of 10.12.2026, items 7–10: one autónomo on the server stand, synthetic data only.
import type { TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

export async function auditStand(t: TestContext, now = "2026-12-05T10:00:00Z") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  /** An expense with its supplier's invoice decided by the owner. */
  async function purchase(id: string, input: { supplier: string; date: string; minor: string; vat: object; regime: string; country: string; vatNumber: string | null }) {
    await call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: input.supplier, category: "other", date: input.date,
      minor: input.minor, currency: "EUR", basis: "Factura", vat: input.vat } });
    await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: input.regime, supplierName: input.supplier,
      country: input.country, vatNumber: input.vatNumber, reference: `F-${id}` });
  }
  return { ...host, call, purchase };
}
