// K2b, check 2, property: a defect of the books is never «Сходятся». 400 random years by cash with purchases (confirmed and
// with an unconfirmed IVA regime), quarters whose 130 is filed (some purchases entered after the filing): the books as the
// calculation counts them agree; the books with +50,00 on the cost of one or more purchases (the reviewer's mutation) are
// red — in a filed quarter, in an open one (where the target reads the books, the former selection catches it) and on an
// unconfirmed purchase. The reconciliation is composed as `books.reconcile` composes it. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { booksIrpf } from "../../src/core/books/irpf.ts";
import type { BookLine } from "../../src/core/books/model.ts";
import { booksVerdict, irpfOfYear, reconcileIrpf } from "../../src/core/books/reconcile.ts";
import { yearTotals, type TaxDeductions } from "../../src/core/cashflow/tax.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const pad = (n: number) => String(n).padStart(2, "0");
const quarterOfDay = (date: string) => Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
const regime = { method: "normal" as const, activity: "professional" as const, startsOn: null, source: "test", confirmed: true };
const none = () => ({ minor: 0n, rows: [] });

test("K2b, проверка 2: дефект книги (+50,00 к расходу покупки) никогда не «Сходятся»; книга без дефекта — «Сходятся» (400 лет)", () => {
  const seen = { clean: 0, mutated: 0, filed: 0, open: 0, unconfirmed: 0, late: 0 };
  for (let round = 0; round < 400; round++) {
    const next = generator(61000 + round);
    const today = next(3) === 0 ? "2027-01-20" : `2026-${pad(4 + next(9))}-${pad(1 + next(28))}`;
    const current = today.startsWith("2027") ? 5 : quarterOfDay(today);
    const filed = new Set([1, 2, 3, 4].filter(q => q < current && next(2)).map(q => `2026:${q}`));
    const until = today.startsWith("2027") ? "2026-12-31" : today;
    const lines: BookLine[] = [];
    const rows: TaxDeductions["rows"][number][] = [];
    const live: NonNullable<TaxDeductions["live"]>[number][] = [];
    const mutate = next(2) === 0;
    let mutated = 0;
    for (let index = 0; index < 1 + next(8); index++) {
      const date = `2026-${pad(1 + next(12))}-${pad(1 + next(28))}`;
      if (date > until) continue;
      const base = BigInt(1_000 + next(500_000));
      const vat = base * 21n / 100n;
      const unconfirmed = next(4) === 0;
      const frozen = filed.has(`2026:${quarterOfDay(date)}`);
      // A purchase entered after its quarter's 130 was filed: in the live rows, not in the filed ones.
      const late = frozen && next(3) === 0;
      const document = `purchase:p${index}`;
      live.push({ document, date, minor: base.toString(), title: `Proveedor ${index}`, hintVatMinor: unconfirmed ? vat.toString() : null });
      if (!late) rows.push({ date, minor: base.toString(), account: "", accountTitle: "", id: `p${index}`, description: `Proveedor ${index}`, reason: "expense" });
      const defect = mutate && next(2) === 0 ? 5_000n : 0n;
      if (defect) {
        mutated++;
        if (unconfirmed) seen.unconfirmed++;
        else if (frozen) seen.filed++;
        else seen.open++;
      }
      if (late) seen.late++;
      lines.push({ number: null, counterparty: null, currency: "EUR", book: "received", document, title: `Proveedor ${index}`, operationOn: date,
        period: { year: 2026, quarter: quarterOfDay(date) }, irpf: { minor: ((unconfirmed ? base + vat : base) + defect).toString(), date },
        vat: unconfirmed ? { treatment: "unclassified" } as unknown as BookLine["vat"] : null });
    }
    const deductions: TaxDeductions = { rows, live, depreciationThrough: none };
    const input = { today, operations: [], subscriptions: new Map(), archivePayments: [], archiveDeclarations: [], regime, deductions };
    const books = booksIrpf({ lines, running: [], today, criteria: new Map([[2026, "cash"]]), closedYears: new Set(), filed130: filed });
    const target = yearTotals({ ...input, books }, 2026);
    const former = yearTotals(input, 2026);
    const book = irpfOfYear(lines, 2026, [], today);
    // As books.reconcile: the target's year, then the former selection's unexplained differences (the transition).
    const differences = [...reconcileIrpf(book, target, 2026, "сбор года модели 130", null, target.held, target.mismatches),
      ...reconcileIrpf(book, former, 2026, "прежний расчёт 130", null, target.held, []).filter(row => row.explained === null)];
    const ok = booksVerdict({ guardOk: true, differences, accrualYears: [] }).ok;
    if (mutated) seen.mutated++;
    else seen.clean++;
    assert.equal(ok, mutated === 0, `год ${round}: дефектов ${mutated}, ${JSON.stringify(differences)}`);
  }
  // The classes the property must reach.
  for (const [name, count] of Object.entries(seen)) assert.ok(count >= 20, `${name}: ${count}`);
});
