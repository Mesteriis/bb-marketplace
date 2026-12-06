// Small slice 3, item 1: no reading of the reports fails on expenses as the owner may enter them — a share of business use, a
// date of receipt, every IVA regime of the invoice, a client's compensation, currencies with or without a devengo rate.
// Seeded sets through RPC; every read must answer — a refusal of any kind is a failure. SETS (default 12) sets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

const sets = Number(process.env.SETS ?? 12);
const regimes = ["es_vat", "eu_reverse", "eu_charged", "foreign_reverse", "no_invoice", null] as const;
const reads: [string, object][] = [
  ...[1, 2, 3, 4].map(quarter => ["spainTax.quarter", { year: 2026, quarter }] as [string, object]),
  ["spainTax.invoices", { year: 2026 }], ["spainTax.suppliers", { year: 2026 }], ["spainTax.reconcile", { year: 2026 }],
  ["irpf.deductions", { year: 2026 }], ["irpf.annual", { year: 2026 }], ["irpf.settings", { year: 2026 }],
  ["cashflow.view", {}], ["forecast.view", {}], ["budget.month", { month: "2026-11" }], ["budget.card", { month: "2026-11" }],
  ["expenses.compensationLedger", { year: 2026 }], ["radar.summary", {}], ["forecast.card", {}],
  ["taxPlanning.calendar", { taxpayerId: "biz", from: "2026-01-01", through: "2026-12-31" }],
  ["personal.summary", { month: "2026-11" }], ["settlements.balances", {}], ["russiaTax.year", { year: 2026 }],
];

test(`чтения отчётности не падают на случайных расходах с долей, датой получения, режимами, компенсацией и валютами: ${sets} наборов`, { timeout: 600_000 }, async t => {
  const failures: string[] = [];
  let expenses = 0;
  for (let set = 1; set <= sets; set++) await t.test(`набор ${set}`, async step => {
    let state = set * 48271 % 2147483647;
    const rnd = () => (state = state * 16807 % 2147483647) / 2147483647;
    const int = (n: number) => Math.floor(rnd() * n);
    step.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T10:00:00Z") });
    const { rpc, unlock } = await setup(step);
    const token = await unlock();
    const call = (method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<any>;
    for (const row of [{ kind: "business", id: "biz", name: "Синтетическое дело" },
      { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis S.L.", country: "ES", taxKind: "es_business" }]) await call("registry.add", row);
    for (let i = 0; i < 3 + int(6); i++) {
      const currency = ["EUR", "EUR", "USD", "RUB"][int(4)];
      const base = (1 + int(5000)) * 100;
      const percent = [undefined, 0, 50, 100][int(4)];
      const date = `2026-${String(1 + int(11)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`;
      const vat = currency === "EUR" || int(2) ? { baseMinor: String(base), rate: "21", vatMinor: String(base * 21 / 100),
        ...percent === undefined ? {} : { businessPercent: percent }, ...int(2) ? { receivedOn: date } : {} } : undefined;
      const expense = { projectId: "_general", id: `e${i}`, supplier: `Synth ${i} SL`, category: ["other", "equipment", "accountant", "ai_subscription"][int(4)], date,
        minor: vat ? String(base + base * 21 / 100) : String(base), currency, basis: "Factura", ...vat ? { vat } : {},
        ...currency !== "EUR" && int(2) ? { fx: { rate: "0.9", on: date, source: "Banco de España (синтетика)" } } : {} };
      try {
        await call("expenses.create", { clientId: int(3) === 0 ? "cl" : null, expense });
      } catch (error: any) {
        if (error?.code === "invalid") continue; // a combination the form refuses is not a reading
        throw error;
      }
      expenses++;
      const regime = regimes[int(regimes.length)];
      if (regime) await call("spainTax.classifyInvoice", { projectId: "_general", expenseId: expense.id, regime, supplierName: expense.supplier,
        country: regime === "es_vat" || regime === "no_invoice" ? "ES" : regime === "foreign_reverse" ? "US" : "IE", vatNumber: null, reference: `R${i}` });
    }
    for (const [method, input] of reads) {
      try {
        await call(method, input);
      } catch (error: any) {
        // Review of small slice 3, finding 3: every read here is valid for this data, so any refusal — «invalid» of a wrong
        // input or a missing method above all — is a failure, never an answer.
        failures.push(`набор ${set}: ${method} — ${error?.code ?? "error"}: ${String(error?.message).slice(0, 160)}`);
      }
    }
  });
  console.log(`наборов ${sets}, расходов ${expenses}, падений ${failures.length}`);
  assert.ok(expenses > sets * 3);
  assert.deepEqual(failures.slice(0, 10), []);
});
