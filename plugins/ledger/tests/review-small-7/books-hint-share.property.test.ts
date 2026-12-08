// Review of small slice 7, finding 1, the property: unconfirmed purchases with and without a share of business use through
// RPC — the books and the calculation counted by their own code — give no red 303 row; a cent moved on either side of a
// shared row is red. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BookLine } from "../../src/core/books/model.ts";
import { reconcileVat, type VatCalc } from "../../src/core/books/reconcile.ts";
import { settlementStand } from "../settlements/fixture.ts";

const histories = Number(process.env.HISTORIES ?? 12);

test(`неподтверждённые покупки с долями 100 / 50 / 30 %: ни одной ложной красной строки 303 — ${histories} историй`, { timeout: 900_000 }, async t => {
  let purchases = 0;
  let shared = 0;
  for (let history = 1; history <= histories; history++) await t.test(`история ${history}`, async step => {
    let state = history * 7919 % 2147483647;
    const int = (n: number) => Math.floor((state = state * 48271 % 2147483647) / 2147483647 * n);
    const stand = await settlementStand(step, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
    const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
    await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
    for (let n = 0; n < 1 + int(4); n++) {
      const base = 100 + int(200_000);
      const rate = [21, 10, 4][int(3)];
      const vat = Math.round(base * rate / 100);
      const percent = [undefined, 50, 30][int(3)];
      purchases++;
      if (percent) shared++;
      await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: `p${n}`, supplier: `PROVEEDOR ${n} SL`, category: "other",
        date: `2026-${String(10 + int(3)).padStart(2, "0")}-${String(1 + int(28)).padStart(2, "0")}`, minor: String(base + vat), currency: "EUR",
        basis: "Factura (sintética)", vat: { baseMinor: String(base), rate: String(rate), vatMinor: String(vat), ...percent ? { businessPercent: percent } : {} } } });
    }
    const reconcile = await stand.call("books.reconcile");
    const red = reconcile.differences.filter((row: any) => row.area === "303" && row.explained === null);
    assert.deepEqual(red, []);
  });
  console.log(`покупок ${purchases}, с долей ${shared}`);
  assert.ok(shared >= histories);
});

const document = "purchase:p0";
const book = (base: bigint): BookLine => ({ book: "received", document, number: null, title: "PROVEEDOR 0 SL", counterparty: null,
  operationOn: "2026-11-03", period: { year: 2026, quarter: 4 }, currency: "EUR",
  vat: { treatment: "unclassified", baseMinor: String(base), rate: "0", quotaMinor: "0", deductibleMinor: "0", boxes: [] }, irpf: null } as unknown as BookLine);

test("мутации строки с долей: ±0,01 в книге, в базе или вычете расчёта, чужая доля — красные (2 000 наборов)", () => {
  let state = 20261208;
  const int = (n: number) => Math.floor((state = state * 48271 % 2147483647) / 2147483647 * n);
  // A shared row the calculation would give, by the literal of the finding: 902,74 whole → 373,04 + 78,34 at 50 % (rate 21).
  const base = 74607n;
  const vat = 15667n;
  const calc = (rowBase: bigint, deductible: bigint, percent = 50): VatCalc => ({ period: { year: 2026, quarter: 4 }, changed: [], apart: [], amendments: [],
    rows: [{ key: document, title: "PROVEEDOR 0 SL", hint: true, baseMinor: String(rowBase), vatMinor: "0", deductibleMinor: String(deductible),
      share: { percent, baseMinor: String(base), vatMinor: String(vat) } }] });
  const red = (lines: BookLine[], calcs: VatCalc[]) => reconcileVat(lines, calcs).every(row => row.explained === null);
  assert.equal(reconcileVat([book(90274n)], [calc(37304n, 7834n)])[0].explained?.startsWith("режим счёта не подтверждён"), true);
  for (let i = 0; i < 2000; i++) {
    const cents = BigInt(1 + int(100)) * (int(2) ? 1n : -1n);
    const kind = int(4);
    const mutated = kind === 0 ? red([book(90274n + cents)], [calc(37304n, 7834n)])
      : kind === 1 ? red([book(90274n)], [calc(37304n + cents, 7834n)])
      : kind === 2 ? red([book(90274n)], [calc(37304n, 7834n + cents)])
      : red([book(90274n)], [calc(37304n, 7834n, 30 + int(20))]);
    assert.ok(mutated, `мутация ${kind}, ${cents}`);
  }
});
