// Small slice 5, item 6: the guard of the calculation defects found by the books. Random profiles through RPC, against the
// answers of 83a13513 (captured with its code: LEDGER_BASE=<copy of 83a13513>/plugins/ledger LEDGER_GOLDEN_WRITE=1):
// - 20 profiles WITHOUT the four cases (no fee, no retention, no share of business use, cobros): every answer the same,
//   byte for byte once the random ids are named alike;
// - 20 profiles with one case each (a fee with IVA, a fee without IVA, a retention, a share of business use): 303 and the
//   register the same; what changes is IRPF only (the tax target, model 100 and its deductions, and the budget and the
//   forecast that set money aside for it) — and with a fee without IVA the target's income less expenses is the same.
// Devengo (item 4) and closed years have their literal tests (accrual.test.ts, closed-year.test.ts). PROFILES (default 20).
import { withoutVatSource } from "../support/vat-source.ts";
import { withoutAuditNotes } from "../support/audit-notes.ts";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { settlementStand as standHere } from "../settlements/fixture.ts";

const base = process.env.LEDGER_BASE;
const settlementStand = base ? (await import(`${base}/tests/settlements/fixture.ts`)).settlementStand as typeof standHere : standHere;
const golden = new URL("./fixtures/answers-83a13513.json", import.meta.url);
const profiles = Number(process.env.PROFILES ?? 20);
const cases = ["fee", "fee_no_iva", "retention", "share"] as const;
type Case = typeof cases[number] | null;
const irpfOnly = new Set(["cashflow.view", "irpf.annual", "irpf.deductions", "budget.month", "forecast.view"]);

/** Random ids (documents, the stand's account) named alike: the rest byte for byte. */
const normalise = (value: unknown) => JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu, "ID")
  .replace(/acct-[0-9a-f]{8}/gu, "ACCOUNT");
const day = (month: number, d: number) => `2026-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const money = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

async function profile(t: Parameters<typeof standHere>[0], seed: number, kind: Case) {
  let state = seed * 7919 % 2147483647;
  const rnd = () => (state = state * 48271 % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(rnd() * n);
  const spanish = kind === "fee_no_iva" ? false : kind === "fee" || kind === "retention" ? true : int(2) === 0;
  const rate = spanish ? (["21", "21", "10"] as const)[int(3)] : null;
  const months = Array.from({ length: 1 + int(4) }, () => 1 + int(11)).sort((a, b) => a - b);
  // Numbers and dates of a series go in one order.
  const invoices = months.map(month => day(month, 1 + int(20))).sort().map((on, i) => ({ on, base: (200 + int(4000)) * 100, paid: int(4) !== 0, i }));
  const retention = kind === "retention";
  const totalOf = (base: number) => base + (rate ? Math.round(base * Number(rate) / 100) : 0) - (retention ? Math.round(base * 15 / 100) : 0);
  // The case's fee comes out of the first paid invoice's receipt.
  const feeOf = (i: number) => (kind === "fee" || kind === "fee_no_iva") && i === invoices.find(row => row.paid)?.i ? (5 + int(40)) * 100 : 0;
  const fees = invoices.map(row => feeOf(row.i));
  const receipts = invoices.filter(row => row.paid).map(row => ({ id: `r${row.i}`, date: row.on.replace(/-\d\d$/u, `-${String(21 + int(7))}`),
    amount: money(totalOf(row.base) - fees[row.i]) }));
  const s = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  await s.call("registry.update", spanish
    ? { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business", address: "Calle Real 1, València" }
    : { kind: "client", id: "client", businessId: "biz", name: "Synthetic Inc.", country: "US", taxId: "98-7654321", taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  if (retention) await s.call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" });
  for (const row of invoices) {
    const line = rate ? { description: "Honorarios", minor: String(row.base), vat: "domestic", rate } : { description: "Consulting", minor: String(row.base), vat: "non_eu" };
    const issued = await s.issue(row.on, [line]);
    if (row.paid) await s.pay(`r${row.i}`, [{ invoiceId: issued.id, minor: String(totalOf(row.base)) }], String(fees[row.i]));
  }
  const regimes = ["es_vat", "eu_reverse", "foreign_reverse", "no_invoice"] as const;
  for (let i = 0; i < 1 + int(3); i++) {
    const regime = regimes[int(regimes.length)];
    const amount = (50 + int(900)) * 100;
    const charged = regime === "es_vat" || regime === "no_invoice";
    const vat = { baseMinor: String(amount), rate: charged ? "21" : "0", vatMinor: charged ? String(Math.round(amount * 0.21)) : "0",
      ...kind === "share" && i === 0 ? { businessPercent: 50 } : {} };
    const id = `e${i}`;
    await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: `Synth ${i} SL`, category: "other",
      date: day(1 + int(11), 1 + int(28)), minor: String(amount + Number(vat.vatMinor)), currency: "EUR", basis: "Factura", vat } });
    const country = regime === "eu_reverse" ? "IE" : regime === "foreign_reverse" ? "US" : "ES";
    await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime, supplierName: `Synth ${i}`, country,
      vatNumber: country === "IE" ? "IE9999999W" : null, reference: `R-${i}` });
  }
  const answers: Record<string, string> = {};
  for (const quarter of [1, 2, 3, 4]) answers[`spainTax.quarter ${quarter}`] = normalise(await s.call("spainTax.quarter", { year: 2026, quarter }));
  answers["settlements.balances"] = normalise(await s.call("settlements.balances"));
  answers["cashflow.view"] = normalise(await s.call("cashflow.view"));
  answers["irpf.annual"] = normalise(await s.call("irpf.annual", { year: 2026 }));
  answers["irpf.deductions"] = normalise(await s.call("irpf.deductions", { year: 2026 }));
  answers["budget.month"] = normalise(await s.call("budget.month", { month: "2026-12" }));
  answers["forecast.view"] = normalise(await s.call("forecast.view", {}));
  return answers;
}

const all = [...Array.from({ length: profiles }, (_, i) => [`чистый ${i + 1}`, i + 1, null] as const),
  ...Array.from({ length: profiles }, (_, i) => [`${cases[i % cases.length]} ${i + 1}`, 1000 + i, cases[i % cases.length]] as const)];

test(`страж дефектов расчёта: ${profiles} профилей без случаев побайтно как в 83a13513, ${profiles} со случаем — меняется только IRPF`, { timeout: 900_000 }, async t => {
  const got: Record<string, Record<string, string>> = {};
  for (const [name, seed, kind] of all) await t.test(name, async step => { got[name] = await profile(step, seed, kind); });
  if (base && process.env.LEDGER_GOLDEN_WRITE === "1") {
    writeFileSync(golden, JSON.stringify(got, null, 1) + "\n");
    return;
  }
  const want = JSON.parse(readFileSync(golden, "utf8")) as typeof got;
  assert.deepEqual(Object.keys(got), Object.keys(want));
  // K2b (owner's decision of 08.12.2026): by cash the target and model 100 read the record books — the answer names its
  // source, the source rows name the books' documents. Only those are left out; every figure is compared as before.
  const strip = (method: string, answer: string) => {
    // K2b, stage 2: 303 names its source the same way — those three fields only.
    if (method.startsWith("spainTax.quarter")) return JSON.stringify(withoutVatSource(JSON.parse(answer)));
    if (method !== "cashflow.view" && method !== "irpf.annual") return answer;
    const view = JSON.parse(answer);
    const target = view.taxTarget ?? view;
    delete target.source;
    delete target.sourceReason;
    if (target.sources) target.sources = { income: { count: 0, rows: [] }, expenses: { count: 0, rows: [] }, payments: target.sources.payments };
    // Tax audit of 10.12.2026: the two notes of items 3 and 5 only; the figures are compared as before.
    return JSON.stringify(withoutAuditNotes(view));
  };
  for (const name of Object.keys(got)) for (const method of Object.keys(got[name])) {
    got[name][method] = strip(method, got[name][method]);
    want[name][method] = strip(method, want[name][method]);
  }
  let changedCases = 0;
  for (const [name, , kind] of all) {
    const changed = Object.keys(want[name]).filter(method => got[name][method] !== want[name][method]);
    if (kind === null) {
      assert.deepEqual(changed, [], name);
      continue;
    }
    // 303 and the register never move; IRPF does, and only it.
    assert.deepEqual(changed.filter(method => !irpfOnly.has(method)), [], name);
    if (changed.length) changedCases++;
    if (kind === "fee_no_iva") {
      const net = (answer: string) => JSON.parse(answer).taxTarget.netMinor;
      assert.equal(net(got[name]["cashflow.view"]), net(want[name]["cashflow.view"]), `${name}: доход − расходы`);
    }
  }
  console.log(`профилей ${all.length}, со случаем изменились ${changedCases} из ${profiles}`);
  // The cases do reach the figures.
  assert.ok(changedCases >= profiles / 2, String(changedCases));
});
