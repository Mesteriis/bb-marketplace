// K2a, property: 1 000 random histories of documents (amounts changed, moved to another period, gone, back, in another
// currency without a rate), posted after every step — posting again adds nothing, the guard passes, every document's net
// equals its last line and stands in one period only, nothing recorded is ever changed; the reconciliation with a
// calculation counting the same documents is empty and finds exactly the one document a calculation counts otherwise.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBooks } from "../../src/core/books/check.ts";
import type { BookEntry, BookLine } from "../../src/core/books/model.ts";
import { postBooks } from "../../src/core/books/post.ts";
import { reconcileVat, type VatCalc } from "../../src/core/books/reconcile.ts";
import { generator } from "../spain-tax/archive-profile.ts";

test("K2a, свойство ядра: 1 000 историй — повтор ничего не добавляет, страж проходит, остаток = последняя строка в одном периоде, записанное не меняется; сверка 303 находит ровно изменённый документ", () => {
  for (let round = 0; round < 1000; round++) {
    const next = generator(20261206 + round);
    const documents = Array.from({ length: 1 + next(6) }, (_, index) => `${["sale", "purchase", "income", "expense"][next(4)]}:d${index}`);
    let entries: BookEntry[] = [];
    for (let step = 0; step < 1 + next(8); step++) {
      const lines: BookLine[] = documents.flatMap(document => {
        if (next(5) === 0) return [];
        const book = document.startsWith("sale") || document.startsWith("income") ? "issued" as const : "received" as const;
        const base = String(next(3) === 0 ? -(1 + next(50_000)) : 1 + next(500_000));
        const rub = next(10) === 0;
        return [{ book, document, number: null, title: document, counterparty: null, operationOn: "2026-11-15",
          period: { year: 2026 + next(2), quarter: 1 + next(4) }, currency: rub ? "RUB" : "EUR",
          vat: rub ? null : { treatment: "domestic", baseMinor: base, rate: "21", quotaMinor: String(BigInt(base) * 21n / 100n), deductibleMinor: book === "received" ? String(BigInt(base) * 21n / 100n) : "0", boxes: [] },
          irpf: rub ? null : { minor: base, date: "2026-11-15" }, ...rub ? { outside: "no_rate" as const } : {} }];
      });
      const before = JSON.stringify(entries);
      const added = postBooks(lines, entries, `2026-12-${String(1 + step).padStart(2, "0")}`);
      assert.equal(JSON.stringify(entries), before, `история ${round}: записанное изменилось`);
      entries = [...entries, ...added];
      assert.deepEqual(postBooks(lines, entries, "2026-12-31"), [], `история ${round}, шаг ${step}: повтор добавил записи`);
      assert.deepEqual(checkBooks(entries, lines), { ok: true, problems: [] }, `история ${round}, шаг ${step}`);
      assert.deepEqual(entries.map(row => row.seq), entries.map((_, index) => index + 1), `история ${round}: номера записей`);
      // The calculation counting exactly these documents: no difference. One document counted 1 cent more: exactly one
      // difference, naming it, unexplained.
      const calcs = new Map<string, VatCalc & { rows: VatCalc["rows"][number][] }>();
      for (const line of lines) {
        if (!line.vat) continue;
        const key = `${line.period.year}:${line.period.quarter}`;
        const calc = calcs.get(key) ?? { period: line.period, rows: [], changed: [], apart: [], amended: new Set<string>() };
        calc.rows.push({ key: line.document, title: line.title, baseMinor: line.vat.baseMinor, vatMinor: line.vat.quotaMinor, deductibleMinor: line.vat.deductibleMinor });
        calcs.set(key, calc);
      }
      assert.deepEqual(reconcileVat(entries, [...calcs.values()]), [], `история ${round}, шаг ${step}: сверка`);
      const counted = [...calcs.values()].flatMap(calc => calc.rows.map(row => ({ calc, row })));
      if (counted.length) {
        const { calc, row } = counted[next(counted.length)];
        const other = { ...calc, rows: calc.rows.map(item => item === row ? { ...item, baseMinor: String(BigInt(item.baseMinor) + 1n) } : item) };
        const differences = reconcileVat(entries, [...calcs.values()].map(item => item === calc ? other : item));
        assert.deepEqual(differences.map(item => [item.area, item.document, item.explained]), [["303", row.key, null]], `история ${round}, шаг ${step}: расхождение`);
      }
    }
  }
});
