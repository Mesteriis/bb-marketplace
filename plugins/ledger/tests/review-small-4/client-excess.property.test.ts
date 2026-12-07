// Small slice 4, the parent's rule, item 4: on random histories through RPC
// - the note of the third quarter is a function of the events dated by its end only: every later event (a payment of the
//   fourth quarter, a new invoice, a correction, a set-off, an unlink) leaves it as it was;
// - the figures of every calculation equal those of 83a13513 (the golden was captured with its code:
//   LEDGER_BASE=<copy of 83a13513>/plugins/ledger LEDGER_GOLDEN_WRITE=1 node --test this file).
// Figures are compared as a multiset of «path with indices dropped = value»: rows of corrections made on one day come in an
// order of their random ids (a known behaviour, review of small slice 3), their cells are the same. HISTORIES (default 10).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { settlementStand as standHere } from "../settlements/fixture.ts";

const base = process.env.LEDGER_BASE;
const settlementStand = base ? (await import(`${base}/tests/settlements/fixture.ts`)).settlementStand as typeof standHere : standHere;
const golden = new URL("./fixtures/excess-figures-83a13513.json", import.meta.url);
const histories = Number(process.env.HISTORIES ?? 10);
const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };

function figures(value: unknown, path = "", out: string[] = []) {
  if (Array.isArray(value)) value.forEach(item => figures(item, `${path}/*`, out));
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string" && /(Minor|Bps)$/u.test(key)) out.push(`${path}/${key}=${item}`);
    else figures(item, `${path}/${key}`, out);
  } else if (typeof value === "number") out.push(`${path}=${value}`);
  return out;
}
const day = (month: number, d: number) => `2026-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const money = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

test(`заметка III квартала не меняется от событий после его конца; цифры расчётов как в 83a13513: ${histories} историй`, { timeout: 900_000 }, async t => {
  const got: Record<string, string[]> = {};
  /** K2b: what each history set off from the client's advance (the old calculation took it in at the receipt, with its IVA). */
  const offsets: Record<string, number> = {};
  let later = 0;
  let said = 0;
  for (let history = 1; history <= histories; history++) await t.test(`история ${history}`, async step => {
    let state = history * 69621 % 2147483647;
    const rnd = () => (state = state * 48271 % 2147483647) / 2147483647;
    const int = (n: number) => Math.floor(rnd() * n);
    const totalOf = (base: number) => base + Math.round(base * 21 / 100);
    // Receipts are the bank's: all of them exist from the start, dated in the third or the fourth quarter.
    const q3 = Array.from({ length: 1 + int(3) }, (_, i) => ({ id: `q3-${i}`, date: day(7 + int(3), 1 + int(28)), minor: (50 + int(3000)) * 100 }));
    const q4 = Array.from({ length: 1 + int(2) }, (_, i) => ({ id: `q4-${i}`, date: day(10 + int(2), 1 + int(28)), minor: (50 + int(3000)) * 100 }));
    const s = await settlementStand(step, [...q3, ...q4].map(row => ({ id: row.id, date: row.date, amount: money(row.minor) })), "2026-12-21T10:00:00Z");
    const { call } = s;
    await call("registry.update", spanish);
    const invoices: { id: string; base: number }[] = [];
    const payments: string[] = [];
    const issue = async (on: string) => {
      const base = (100 + int(2500)) * 100;
      invoices.push({ id: (await s.issue(on, [{ description: "Honorarios", minor: String(base), vat: "domestic", rate: "21" }])).id, base });
    };
    // The oldest open invoices first, each to its rest; the rest of the receipt is the client's advance.
    const pay = async (receipt: { id: string; minor: number }) => {
      let left = receipt.minor;
      const allocations: { invoiceId: string; minor: string }[] = [];
      for (const invoice of invoices) {
        if (left <= 0 || int(4) === 0) continue;
        const rest = Number((await call("invoices.get", { id: invoice.id })).restMinor ?? 0);
        const minor = Math.min(rest, left);
        if (minor > 0) allocations.push({ invoiceId: invoice.id, minor: String(minor) });
        left -= minor;
      }
      payments.push((await s.pay(receipt.id, allocations)).payment.id);
    };
    // Numbers and dates of a series go in one order: the third quarter's invoices by date.
    for (const on of Array.from({ length: 1 + int(3) }, () => day(7 + int(3), 1 + int(28))).sort()) await issue(on);
    for (const receipt of q3) await pay(receipt);
    const third = async () => (await call("spainTax.quarter", { year: 2026, quarter: 3 })).issues.filter((note: string) => note.includes("не распределёнными по счетам"));
    const before = await third();
    if (before.length) said++;
    // Events after the third quarter, in a random order; a refusal of the core (a correction beyond the base, nothing to set
    // off) is part of the history — the same on both versions.
    const events = [...q4.map(row => ({ kind: "pay" as const, row })), ...Array.from({ length: 2 + int(4) }, () => ({ kind: (["invoice", "rectify", "offset", "unlink"] as const)[int(4)] }))]
      .map(event => ({ event, order: rnd() })).sort((a, b) => a.order - b.order).map(row => row.event);
    for (const event of events) {
      try {
        if (event.kind === "pay") await pay(event.row);
        else if (event.kind === "invoice") await issue(day(12, 1 + int(21)));
        else if (event.kind === "rectify") {
          const invoice = invoices[int(invoices.length)];
          const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Descuento", lines: [{ index: 0, minor: String(-Math.max(100, Math.round(invoice.base * (5 + int(90)) / 100))) }] };
          await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
        } else if (event.kind === "offset") {
          const advance = Number((await call("settlements.balances"))[0]?.advanceMinor ?? 0);
          const open = [];
          for (const invoice of invoices) open.push({ invoice, rest: Number((await call("invoices.get", { id: invoice.id })).restMinor ?? 0) });
          const target = open.find(row => row.rest > 0);
          if (!advance || !target) continue;
          const input = { clientId: "client", contractId: "deal", invoiceId: target.invoice.id, minor: String(Math.min(advance, target.rest)), on: "2026-12-21" };
          await call("settlements.offset", { requestId: randomUUID(), ...input, confirmation: (await call("settlements.previewOffset", input)).token });
          offsets[`история ${history}`] = (offsets[`история ${history}`] ?? 0) + Number(input.minor);
        } else if (payments.length) {
          const input = { paymentId: payments.splice(int(payments.length), 1)[0], on: "2026-12-21", reason: "Отвязка стенда" };
          await call("settlements.unlink", { requestId: randomUUID(), ...input, confirmation: (await call("settlements.previewUnlink", input)).token });
        }
      } catch (error: any) {
        if (!["invalid", "conflict"].includes(error?.code)) throw error;
        continue;
      }
      later++;
      if (!base) assert.deepEqual(await third(), before, `${event.kind}: заметка III квартала изменилась`);
    }
    const res: Record<string, unknown> = {};
    for (const quarter of [3, 4]) res[`spainTax.quarter ${quarter}`] = await call("spainTax.quarter", { year: 2026, quarter });
    res["cashflow.view"] = await call("cashflow.view");
    res["irpf.annual"] = await call("irpf.annual", { year: 2026 });
    res["irpf.deductions"] = await call("irpf.deductions", { year: 2026 });
    res["spainTax.reconcile"] = await call("spainTax.reconcile", { year: 2026 });
    res["settlements.balances"] = await call("settlements.balances");
    res["budget.month"] = await call("budget.month", { month: "2026-12" });
    res["forecast.view"] = await call("forecast.view", {});
    got[`история ${history}`] = figures(res).sort();
  });
  if (base && process.env.LEDGER_GOLDEN_WRITE === "1") {
    writeFileSync(golden, JSON.stringify(got, null, 1) + "\n");
    return;
  }
  const want = JSON.parse(readFileSync(golden, "utf8")) as typeof got;
  assert.deepEqual(Object.keys(got), Object.keys(want));
  // K2b, stage 1 (by cash the IRPF reads the books): the figures differ from 83a13513 by the client's advance alone — the
  // old calculation took the whole receipt in at its day; the books count the invoice's base share of what paid it (a
  // set-off of the advance pays an invoice on its day, its IVA no income). Proof per history: old − new income = the
  // advance left + the IVA of what was set off (to a cent per set-off); every other figure that changed is listed «was → now».
  const changes = JSON.parse(readFileSync(new URL("./fixtures/k2b-changes.json", import.meta.url), "utf8")) as Record<string, { gone: string[]; added: string[] }>;
  const income = (rows: readonly string[]) => Number(rows.find(row => row.startsWith("/irpf.annual/incomeMinor="))!.split("=")[1]);
  for (const key of Object.keys(want)) {
    const left = [...want[key]];
    const added: string[] = [];
    for (const row of got[key]) { const at = left.indexOf(row); if (at >= 0) left.splice(at, 1); else added.push(row); }
    assert.deepEqual({ gone: left, added }, changes[key] ?? { gone: [], added: [] }, `${key}: отличия от 83a13513`);
    const advance = Number(got[key].find(row => row.startsWith("/settlements.balances/*/advanceMinor="))?.split("=")[1] ?? 0);
    const offset = offsets[key] ?? 0;
    const delta = income(want[key]) - income(got[key]);
    assert.ok(Math.abs(delta - advance - offset * 21 / 121) <= 1 + (offset ? 4 : 0), `${key}: доход ${income(want[key])} → ${income(got[key])}, аванс ${advance}, зачтено ${offset}`);
  }
  console.log(`историй ${histories}, с заметкой III квартала ${said}, поздних событий ${later}`);
  // The histories do reach later events, and some have a note of the third quarter to keep.
  assert.ok(later > histories);
  assert.ok(said >= 2, String(said));
});
