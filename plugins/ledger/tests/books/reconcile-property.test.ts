// K2a, review 1, property of the reconciliation on 1 000 random sets: an explanation of the calculation holds only for its
// exact amount — the same difference one cent off is a discrepancy (before: «rectificativa подана» and «год закрыт» took
// any sum, 759 of 759 and 1 000 of 1 000 in the reviewer's probe). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileIrpf, reconcileVat, type VatCalc } from "../../src/core/books/reconcile.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const line = (document: string, base: bigint, quota: bigint): BookLine => ({ book: "issued", document, number: "N", title: "Cliente", counterparty: null,
  operationOn: "2026-11-30", period: { year: 2026, quarter: 4 }, currency: "EUR",
  vat: { treatment: "domestic", baseMinor: base.toString(), rate: "21", quotaMinor: quota.toString(), deductibleMinor: "0", boxes: ["07", "09"] }, irpf: null });
const empty = (rows: VatCalc["rows"] = []): VatCalc => ({ period: { year: 2026, quarter: 4 }, rows, changed: [], apart: [], amendments: [] });

test("K2a, свойство сверки: объяснения «rectificativa подана», «не вошло», «после подачи», «год закрыт» — только при точной сумме (1 000 наборов)", () => {
  let checked = 0;
  for (let round = 0; round < 1000; round++) {
    const next = generator(35000 + round);
    const base = BigInt(1_000 + next(1_000_000));
    const quota = base * 21n / 100n;
    const off = next(2) === 0 ? 0n : BigInt(1 + next(1_000)) * (next(2) ? 1n : -1n);
    const document = `sale:d${round}`;
    const kind = next(4);
    let calc: VatCalc;
    if (kind === 0) calc = { ...empty(), amendments: [{ documents: new Set([document]), quotaMinor: (quota + off).toString() }] };
    else if (kind === 1) calc = { ...empty(), apart: [{ key: document, baseMinor: (base + off).toString(), vatMinor: quota.toString(), deductibleMinor: "0" }] };
    else if (kind === 2) calc = { ...empty([{ key: document, title: "Cliente", hint: false, baseMinor: "100", vatMinor: "21", deductibleMinor: "0" }]),
      changed: [{ key: document, baseMinor: (base - 100n + off).toString(), vatMinor: (quota - 21n).toString(), deductibleMinor: "0" }] };
    else {
      const book = { incomeMinor: base.toString(), expensesMinor: "0" };
      const [difference] = reconcileIrpf(book, { incomeMinor: (base + 777n).toString(), expensesMinor: "0" }, 2025, "модель 100",
        { on: "2026-03-01", live: { incomeMinor: (base + off).toString(), expensesMinor: "0" } });
      assert.equal(difference.explained !== null, off === 0n, `набор ${round}: год закрыт, разница ${off}`);
      checked++;
      continue;
    }
    const [difference] = reconcileVat([line(document, base, quota)], [calc]);
    assert.equal(difference.document, document);
    assert.equal(difference.explained !== null, off === 0n, `набор ${round}: вид ${kind}, разница ${off} → ${difference.explained}`);
    checked++;
  }
  assert.equal(checked, 1000);
});
