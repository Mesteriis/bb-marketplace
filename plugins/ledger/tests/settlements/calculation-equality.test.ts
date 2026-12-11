import assert from "node:assert/strict";
import { withoutVatSource } from "../support/vat-source.ts";
import { withoutAuditNotes } from "../support/audit-notes.ts";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { randomProfile } from "./random-set.ts";

// The calculated RPC answers of the base K1 is merged onto — main at b38d3f11, the installed version's audit fixes — on
// seeded random synthetic profiles without manual invoices, captured with that commit's code
// (tests/settlements/random-set.ts; first captured with 3e82031c). K1 keeps them byte for byte, except the changes the design
// names (docs/specs/2026-12-05-accounting-core-design.md, п. 4), and only these:
// - `forecast.view`: Spain's expected invoice receipts (`sources.income`, `incomeMinor`, `incomeMissing`) and the balances
//   they drive (`startMinor`, `endMinor`, `negative`, `belowCushion`, `firstDip`, `incomeGap`);
// - `cashflow.view`: the new envelope «Ожидаемые поступления по счетам» (`receivable`).
// Every profile has its register posted first (invoices issued in Ledger and carried over, bank payments).
const expected = JSON.parse(readFileSync(new URL("./fixtures/answers-b38d3f11.json", import.meta.url), "utf8")) as
  Record<string, Record<string, string>>;

/** Spain's income and the balances it drives; everything else of the forecast must stay. */
function withoutReceipts(answer: string) {
  const view = JSON.parse(answer);
  for (const plan of [view.ES.base, view.ES.scenario]) {
    if (!plan) continue;
    delete plan.firstDip;
    delete plan.incomeGap;
    for (const row of plan.rows) {
      for (const field of ["incomeMinor", "incomeMissing", "startMinor", "endMinor", "negative", "belowCushion"]) delete row[field];
      delete row.sources.income;
    }
  }
  return JSON.stringify(view);
}

function withoutReceivable(answer: string) {
  const view = JSON.parse(answer);
  view.spain.envelopes = view.spain.envelopes.filter((row: { id: string }) => row.id !== "receivable");
  return JSON.stringify(view);
}

/**
 * Merged with the second queue (tax audit, 19b0fec7) onto K1, its named changes only: the IV quarter due on the next working
 * day (item 21: 30.01.2027 is a Saturday → 01.02.2027) and so the same reserve (`neededMinor`) spread over one month more —
 * the monthly share, its months and the «Отложить» line of «Свободно»; and texts (notes, assumptions, the notes of lines),
 * which carry no figure. Every other figure stays byte for byte.
 */
function withoutSecondQueue(answer: string) {
  const dated = answer.replaceAll("2027-01-30", "2027-02-01").replaceAll("30.01.2027", "01.02.2027");
  return JSON.stringify(JSON.parse(dated, (key, value) => {
    if (["notes", "assumptions", "note"].includes(key) || key === "monthlyMinor" || key === "months") return undefined;
    if (key === "freeLines" && Array.isArray(value)) return value.filter((line: { label?: string }) => !line.label?.startsWith("Отложить"));
    if (key === "freeMinor") return undefined;
    return value;
  }));
}

/**
 * Small slice 5, item 1: a bank fee kept out of a client's payment is an expense of its own and the income is the whole base
 * share — on these invoices without IVA: the receipt's income row higher by the fee, a «bank_fee» expense row of the fee,
 * the target's income and expenses each higher by it, the net the same. Taken back exactly; every other figure stays.
 */
function withoutFees(answer: string) {
  const view = JSON.parse(answer);
  const target = view.taxTarget;
  const fees = target.sources.expenses.rows.filter((row: { reason: string }) => row.reason === "bank_fee");
  let sum = 0n;
  for (const fee of fees) {
    // K2b: the rows name the books' documents — a fee `fee:<receipt>`, its receipt's income `income:<receipt>`.
    const income = target.sources.income.rows.find((row: { id: string }) => row.id === fee.id.replace(/^fee:/u, "income:"));
    assert.ok(income, `доход поступления ${fee.id}`);
    income.minor = (BigInt(income.minor) - BigInt(fee.minor)).toString();
    sum += BigInt(fee.minor);
  }
  target.sources.expenses.rows = target.sources.expenses.rows.filter((row: { reason: string }) => row.reason !== "bank_fee");
  target.sources.expenses.count -= fees.length;
  target.incomeMinor = (BigInt(target.incomeMinor) - sum).toString();
  target.expensesMinor = (BigInt(target.expensesMinor) - sum).toString();
  return JSON.stringify(view);
}

/** The fees of the target (cashflow) are the same in model 100: its income and expenses, each higher by their sum. */
function annualWithoutFees(answer: string, cashflow: string) {
  const sum = JSON.parse(cashflow).taxTarget.sources.expenses.rows.filter((row: { reason: string }) => row.reason === "bank_fee")
    .reduce((total: bigint, row: { minor: string }) => total + BigInt(row.minor), 0n);
  const view = JSON.parse(answer);
  if (!sum) return answer;
  // The two figures and the lines that show them (Ingresos, Gastos).
  for (const key of ["incomeMinor", "expensesMinor"]) {
    if (view[key] === null) continue;
    const before = view[key];
    view[key] = (BigInt(before) - sum).toString();
    for (const line of view.lines ?? []) if (line.minor === before) line.minor = view[key];
  }
  return JSON.stringify(view);
}

/**
 * K2b (owner's decision of 08.12.2026): by cash the target and model 100 read the record books — the answer names its source,
 * and the source rows name the books' documents, not the bank operation. Only those two are left out of the comparison; every
 * figure is compared as before.
 */
function withoutBooksSource(answer: string) {
  const view = JSON.parse(answer);
  const target = view.taxTarget ?? view;
  delete target.sourceReason;
  delete target.source;
  if (target.sources) target.sources = { income: { count: 0, rows: [] }, expenses: { count: 0, rows: [] }, payments: target.sources.payments };
  return JSON.stringify(view);
}

for (const seed of Object.keys(expected)) {
  test(`расчётные RPC на случайном наборе ${seed} без ручных счетов — побайтно как в b38d3f11, кроме ожидаемых поступлений`, async t => {
    const { answers, bb, call } = await randomProfile(t, Number(seed));
    // The data as the base left it, posted to the settlements register as the plugin does on start.
    const posted = postSettlements(bb.storage.database() as unknown as ImportDatabase, "2026-12-05T10:00:00.000Z");
    assert.ok(posted > 0, "регистр проведён");
    assert.equal((await call("settlements.check")).ok, true);
    const actual = await answers();
    // The one new envelope appears exactly when a client owes something in EUR.
    const owed = (await call("settlements.balances")).some((row: { currency: string; minor: string }) => row.currency === "EUR" && BigInt(row.minor) > 0n);
    assert.equal(JSON.parse(actual["cashflow.view {}"]).spain.envelopes.some((row: { id: string }) => row.id === "receivable"), owed);
    // The spread itself, for one profile, by literals: the reserve of b38d3f11 over two months instead of one.
    if (seed === "11") {
      const aside = JSON.parse(actual["cashflow.view {}"]).setAside;
      assert.deepEqual([aside.neededMinor, aside.months, aside.monthlyMinor, aside.dueOn], [JSON.parse(expected[seed]["cashflow.view {}"]).setAside.neededMinor, 2, "104580", "2027-02-01"]);
      assert.equal(JSON.parse(expected[seed]["cashflow.view {}"]).setAside.monthlyMinor, "156870");
    }
    for (const [call, answer] of Object.entries(expected[seed])) {
      if (call.startsWith("forecast.view")) assert.equal(withoutSecondQueue(withoutReceipts(actual[call])), withoutSecondQueue(withoutReceipts(answer)), call);
      // The owner's word of 11.12.2026: a balance line names its origin — that field only (`support/audit-notes.ts`).
      else if (call.startsWith("cashflow.view")) assert.equal(JSON.stringify(withoutAuditNotes(JSON.parse(withoutBooksSource(withoutSecondQueue(withoutFees(withoutReceivable(actual[call]))))))),
        JSON.stringify(withoutAuditNotes(JSON.parse(withoutBooksSource(withoutSecondQueue(answer))))), call);
      else if (call.startsWith("irpf.annual")) assert.equal(withoutBooksSource(withoutSecondQueue(annualWithoutFees(actual[call], actual["cashflow.view {}"]))), withoutBooksSource(withoutSecondQueue(answer)), call);
      // K2b, stage 2: 303 names its source — those three fields only are left out.
      else if (call.startsWith("spainTax.quarter")) assert.equal(JSON.stringify(withoutVatSource(JSON.parse(withoutSecondQueue(actual[call])))),
        JSON.stringify(withoutVatSource(JSON.parse(withoutSecondQueue(answer)))), call);
      else assert.equal(withoutSecondQueue(actual[call]), withoutSecondQueue(answer), call);
    }
  });
}
