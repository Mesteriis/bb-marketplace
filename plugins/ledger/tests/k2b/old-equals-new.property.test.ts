// K2b, stage 1, «старый расчёт = новый» through the core, 1 000 random years: the same activity given to the target 130
// once as the calculation's own selection (bank receipts with their income share and fee, the deduction rows of «IRPF»,
// depreciation) and once as the record books' lines (`booksIrpf`) gives the same income, costs, net and every quarter's
// estimate to the cent — with receipts in USD (outside), negative rows, quarters whose 130 is filed (their deduction rows
// as filed, the fee still counted) and depreciation closed and running. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksIrpf } from "../../src/core/books/irpf.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { yearTaxTarget, type TaxDeductions } from "../../src/core/cashflow/tax.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const quarterEnd = (q: number) => `2026-${pad(q * 3)}-${q === 1 || q === 4 ? "31" : "30"}`;
const quarterOfDay = (date: string) => Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
const regime = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "test", confirmed: true };

test("K2b: старый расчёт = новый через ядро — доход, расходы, итог и оценка каждого квартала до цента (1 000 лет)", () => {
  let filedSeen = 0, usdSeen = 0, feeSeen = 0;
  for (let round = 0; round < 1000; round++) {
    const next = generator(52000 + round);
    const today = next(5) === 0 ? "2027-01-15" : `2026-${pad(3 + next(10))}-${pad(1 + next(28))}`;
    const day = () => `2026-${pad(1 + next(12))}-${pad(1 + next(28))}`;
    const operations: any[] = [];
    const lines: BookLine[] = [];
    const head = { number: null, title: "Doc", counterparty: null, currency: "EUR", vat: null } as const;
    for (let index = 0; index < 1 + next(6); index++) {
      const date = day();
      const gross = BigInt(10_000 + next(900_000));
      const income = gross * 100n / 121n;
      const fee = next(4) === 0 ? BigInt(1 + next(2_000)) : 0n;
      const usd = next(10) === 0;
      const id = `r${index}`;
      const period = { year: 2026, quarter: quarterOfDay(date) };
      if (usd) {
        usdSeen++;
        operations.push({ region: "ES", account: "a", accountTitle: "Cuenta", id, date, description: "Cobro", minor: gross.toString(), currency: "USD", invoice: "inv", sphere: "work" });
        lines.push({ ...head, book: "issued", document: `income:${id}`, operationOn: date, period, currency: "USD", irpf: null, outside: "no_rate", foreign: { currency: "USD", minor: gross.toString() } });
        continue;
      }
      if (fee) feeSeen++;
      operations.push({ region: "ES", account: "a", accountTitle: "Cuenta", id, date, description: "Cobro", minor: (gross - fee).toString(), currency: "EUR", invoice: "inv",
        incomeMinor: income.toString(), ...fee ? { feeMinor: fee.toString() } : {}, sphere: "work" });
      lines.push({ ...head, book: "issued", document: `income:${id}`, operationOn: date, period, irpf: { minor: income.toString(), date } });
      if (fee) lines.push({ ...head, book: "received", document: `fee:${id}`, operationOn: date, period, irpf: { minor: fee.toString(), date } });
    }
    const rows: TaxDeductions["rows"][number][] = [];
    for (let index = 0; index < next(6); index++) {
      const date = day();
      const minor = (next(6) === 0 ? -1n : 1n) * BigInt(100 + next(300_000));
      const kind = next(3);
      const document = kind === 0 ? `cost:c${index}` : minor < 0n ? `compensation:purchase:p${index}` : `purchase:p${index}`;
      rows.push({ date, minor: minor.toString(), account: "", accountTitle: "Книги учёта", id: document, description: "Doc", reason: kind === 0 ? "business" : "expense" });
      lines.push({ ...head, book: "received", document, operationOn: date, period: { year: 2026, quarter: quarterOfDay(date) }, irpf: { minor: minor.toString(), date } });
    }
    // Depreciation: a quota per closed quarter (its last day), the running quarter estimated to today.
    const current = today.startsWith("2026") ? quarterOfDay(today) : 5;
    const quotas = [1, 2, 3, 4].filter(q => q < current && next(2)).map(q => ({ q, minor: BigInt(1 + next(50_000)) }));
    for (const quota of quotas) lines.push({ ...head, book: "assets", document: `asset:m:2026Q${quota.q}`, operationOn: "2026-01-02", period: { year: 2026, quarter: quota.q },
      irpf: { minor: quota.minor.toString(), date: quarterEnd(quota.q) } });
    const running = current <= 4 && next(2) ? [{ period: { year: 2026, quarter: current }, minor: String(1 + next(20_000)), asset: { id: "m", title: "Doc" } }] : [];
    const filed = new Set([1, 2, 3, 4].filter(q => q < current && next(3) === 0).map(q => `2026:${q}`));
    filedSeen += filed.size;
    const deductions: TaxDeductions = {
      rows,
      depreciationThrough(date) {
        const minor = quotas.filter(quota => quarterEnd(quota.q) <= date && date.startsWith("2026")).reduce((sum, quota) => sum + quota.minor, 0n)
          + (date >= today && date.startsWith("2026") ? running.reduce((sum, row) => sum + BigInt(row.minor), 0n) : 0n);
        return { minor, rows: minor ? [{ id: "m", title: "Doc", minor }] : [] };
      },
    };
    const input = { today, operations, subscriptions: new Map(), archivePayments: [], archiveDeclarations: [], regime, deductions };
    const books = booksIrpf({ lines, running, today, criteria: new Map([[2026, "cash"]]), closedYears: new Set(), filed130: filed });
    const old = yearTaxTarget(input);
    const now = yearTaxTarget({ ...input, books });
    const shape = (target: typeof old) => [target.incomeMinor, target.expensesMinor, target.netMinor, target.advanceMinor,
      target.quarters.map(row => [row.quarter, row.estimateMinor, row.accruedMinor]), target.notes.filter(note => note.startsWith("Оплаты клиентов не в EUR"))];
    assert.deepEqual(shape(now), shape(old), `год ${round}`);
    assert.deepEqual([old.source, now.source], ["calculation", "books"], `год ${round}: источник`);
  }
  assert.ok(filedSeen >= 200 && usdSeen >= 100 && feeSeen >= 200, JSON.stringify({ filedSeen, usdSeen, feeSeen }));
});
