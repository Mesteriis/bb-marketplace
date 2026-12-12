// The transfer suggestions on a base of the owner's size: thousands of operations not yet explained. The pairs are the
// same as the plain comparison of every debit with every credit gives; the count does not grow with their product.
import assert from "node:assert/strict";
import { test } from "node:test";
import { operationRef, pairRef, suggestTransfers, transferWindowDays, type TransferSuggestion } from "../../src/core/accounts/transfers.ts";
import type { BankOperation } from "../../src/core/reconciliation/csv.ts";
import { bestCpu } from "../speed-measure.ts";

/** The rule as it was first written: every debit against every credit. Kept here as the reference. */
function plain(operations: readonly BankOperation[], taken: ReadonlySet<string>, rejected: ReadonlySet<string>): TransferSuggestion[] {
  const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
  const order = (a: BankOperation, b: BankOperation) => a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id);
  const open = operations.filter(row => !taken.has(operationRef(row)));
  const credits = open.filter(row => BigInt(row.minor) > 0n).sort(order);
  const used = new Set<string>();
  const result: TransferSuggestion[] = [];
  for (const debit of open.filter(row => BigInt(row.minor) < 0n).sort(order)) {
    const amount = (-BigInt(debit.minor)).toString();
    let best: BankOperation | undefined;
    for (const credit of credits) {
      if (used.has(operationRef(credit)) || rejected.has(pairRef(debit, credit)) || credit.account === debit.account || credit.currency !== debit.currency
        || credit.minor !== amount || days(credit.date, debit.date) > transferWindowDays) continue;
      if (!best || days(credit.date, debit.date) < days(best.date, debit.date)) best = credit;
    }
    if (!best) continue;
    used.add(operationRef(best));
    result.push({ from: { account: debit.account, id: debit.id }, to: { account: best.account, id: best.id }, minor: amount, currency: debit.currency,
      fromDate: debit.date, toDate: best.date });
  }
  return result;
}

/** A fixed pseudo-random sequence: the same operations on every run. */
function sequence(seed: number) {
  let state = seed;
  return () => { state = (state * 48_271) % 2_147_483_647; return state; };
}

function operations(count: number, seed: number): BankOperation[] {
  const next = sequence(seed);
  const accounts = ["bbva", "tb", "revolut", "santander"];
  return Array.from({ length: count }, (_, index) => {
    const sum = [1000, 2500, 5000, 12_345, 99, 100_000][next() % 6] + (next() % 4 === 0 ? next() % 300 : 0);
    const day = 1 + next() % 28;
    return { account: accounts[next() % accounts.length], id: `op${index}`, date: `2026-${String(1 + next() % 12).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      minor: next() % 2 ? `-${sum}` : String(sum), currency: next() % 5 ? "EUR" : "RUB", description: "Synthetic" } as BankOperation;
  });
}

test("the pairs are the ones the plain comparison of every debit with every credit gives, taken and rejected ones too", () => {
  for (const seed of [1, 7, 2026]) {
    const rows = operations(1500, seed);
    const first = plain(rows, new Set(), new Set());
    assert.ok(first.length > 100, `пар: ${first.length}`);
    // A third of the found pairs is refused and some of their sides are taken: other pairs come instead.
    const rejected = new Set(first.filter((_, index) => index % 3 === 0).map(pair => pairRef(pair.from, pair.to)));
    const taken = new Set(first.filter((_, index) => index % 7 === 0).flatMap(pair => [operationRef(pair.from), operationRef(pair.to)]));
    assert.deepEqual(suggestTransfers(rows, new Set(), new Set()), first);
    assert.deepEqual(suggestTransfers(rows, taken, rejected), plain(rows, taken, rejected));
    assert.notDeepEqual(plain(rows, taken, rejected), first);
  }
});

test("скорость: предложения переводов на 8 000 операций ≤ 60 мс (процессорное время, лучший из семи тёплых прогонов)", () => {
  const rows = operations(8000, 41);
  const run = () => suggestTransfers(rows, new Set(), new Set());
  assert.ok(run().length > 1000);
  const best = bestCpu(run).elapsed;
  assert.ok(best <= 60, `предложения переводов: ${best.toFixed(1)} мс процессорного времени`);
});
