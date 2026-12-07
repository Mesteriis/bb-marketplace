// K2a, review 1, properties of the books' own sums on 1 000 random sets each — invariants from the norm, never the same
// formula again: a quota within half a cent of base × rate with the base's sign; collections add up to the invoice's base
// once it is paid, an overpayment adds nothing, the retention's shares add up to it; depreciation never passes the cost and
// reaches it; a purchase's cost and deduction add up to the business part of its price. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseAmounts, saleAmounts } from "../../src/core/books/amounts.ts";
import { freeWriteOffs, quarterQuotas } from "../../src/core/books/depreciation.ts";
import type { AssetDocument, PurchaseDocument, SaleDocument } from "../../src/core/books/documents.ts";
import { collections, invoiceTotals } from "../../src/core/books/income.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const placed = { period303: { year: 2026, quarter: 4 }, date303: "2026-11-10" };
const sale = (base: bigint, rate: "21" | "10" | "4", retention: bigint): SaleDocument => ({ key: "sale:s", invoice: "inv", number: "N-1", date: "2026-11-10", issuedOn: "2026-11-10",
  currency: "EUR", client: { id: "c", name: "Cliente", country: "ES", taxId: "B00000000", taxKind: "es_business" }, baseMinor: base.toString(), vat: "domestic", rate,
  quotaMinor: null, origin: null, retention: retention ? { rate: "15", minor: retention.toString() } : null, placed });

test("K2a, свойство сумм: квота продажи — в пределах полцента от база × ставка, со знаком базы (1 000 наборов)", () => {
  for (let round = 0; round < 1000; round++) {
    const next = generator(31000 + round);
    const base = BigInt(next(2) ? 1 + next(9_000_000) : -(1 + next(90_000)));
    const rate = (["21", "10", "4"] as const)[next(3)];
    const quota = BigInt(saleAmounts(sale(base, rate, 0n)).quotaMinor);
    const gap = quota * 100n - base * BigInt(rate);
    assert.ok(gap <= 50n && gap >= -50n, `набор ${round}: ${base} × ${rate} % → ${quota}`);
    assert.ok(base === 0n || (quota >= 0n) === (base > 0n) || quota === 0n, `набор ${round}: знак`);
  }
});

test("K2a, свойство дохода по кассе: оплаты частями (с комиссией, с переплатой) дают базу счёта ровно один раз; удержание — тоже (1 000 наборов)", () => {
  for (let round = 0; round < 1000; round++) {
    const next = generator(32000 + round);
    const base = BigInt(10_000 + next(5_000_000));
    const retention = next(3) === 0 ? base * 15n / 100n : 0n;
    const totals = invoiceTotals([sale(base, "21", retention)], next(4) === 0 ? [{ key: "x", invoice: "inv", number: "N-1", date: "2026-11-10", currency: "EUR", client: null,
      description: "Suplido", minor: String(1 + next(20_000)) }] : []);
    const total = totals.get("inv")!.totalMinor;
    const parts = 1 + next(4);
    const over = next(3) === 0 ? BigInt(1 + next(100_000)) : 0n;
    const payments = Array.from({ length: parts }, (_, index) => {
      const share = index === parts - 1 ? total + over - (total / BigInt(parts)) * BigInt(parts - 1) : total / BigInt(parts);
      const fee = next(4) === 0 && share > 100n ? BigInt(next(100)) : 0n;
      return { key: `p${index}`, invoice: "inv", date: `2026-12-${String(10 + index).padStart(2, "0")}`, netMinor: (share - fee).toString(), feeMinor: fee.toString(), currency: "EUR" };
    });
    const rows = collections(payments, totals);
    const income = rows.reduce((sum, row) => sum + BigInt(row.incomeMinor), 0n);
    const withheld = rows.reduce((sum, row) => sum + BigInt(row.withheldMinor), 0n);
    assert.equal(income, base, `набор ${round}: доход`);
    assert.equal(withheld, retention, `набор ${round}: удержание`);
    assert.ok(rows.every(row => BigInt(row.incomeMinor) >= 0n), `набор ${round}: отрицательная доля`);
    // Paid only in part: never above the base's share of what was paid.
    const partial = collections(payments.slice(0, -1), totals).reduce((sum, row) => sum + BigInt(row.incomeMinor), 0n);
    const paid = payments.slice(0, -1).reduce((sum, row) => sum + BigInt(row.netMinor) + BigInt(row.feeMinor), 0n);
    assert.ok(partial * total <= paid * base, `набор ${round}: частичная оплата`);
  }
});

test("K2a, свойство амортизации: квоты кварталов не превышают стоимость и доходят до неё; свободное списание — целиком в квартале начала и в пределах лимита года (1 000 наборов)", () => {
  const law = [{ id: "law", from: "2015-01-01", until: null, unitLimitMinor: "30000", annualCapMinor: "2500000", priority: 0, groups: null, condition: "new" as const }];
  const groups = [["furniture", 10], ["machinery", 12], ["transport", 16], ["information", 26], ["tools", 30]] as const;
  for (let round = 0; round < 1000; round++) {
    const next = generator(33000 + round);
    const assets: AssetDocument[] = Array.from({ length: 1 + next(4) }, (_, index) => {
      const [group, ratePercent] = groups[next(groups.length)];
      return { id: `a${index}`, title: "Equipo", inServiceOn: `202${next(3)}-${String(1 + next(12)).padStart(2, "0")}-${String(1 + next(28)).padStart(2, "0")}`,
        costMinor: String(next(2) ? 1_000 + next(29_000) : 30_001 + next(3_000_000)), isNew: next(4) !== 0, intangible: next(8) === 0, group, ratePercent,
        writeOff: null, addedAt: null };
    });
    const quotas = quarterQuotas(assets, law, "2036-12-31", null);
    const free = freeWriteOffs(assets, law);
    for (const asset of assets) {
      const own = quotas.filter(row => row.asset.id === asset.id);
      const sum = own.reduce((total, row) => total + BigInt(row.minor), 0n);
      assert.equal(sum, BigInt(asset.costMinor), `набор ${round}: ${asset.id} за всё время`);
      assert.ok(own.every(row => BigInt(row.minor) > 0n), `набор ${round}: пустая квота`);
      if (free.has(asset.id)) {
        assert.deepEqual(own.length, 1, `набор ${round}: свободное — одной квотой`);
        assert.ok(asset.isNew && !asset.intangible && BigInt(asset.costMinor) <= 30_000n, `набор ${round}: не по правилу`);
      }
    }
    const byYear = new Map<string, bigint>();
    for (const asset of assets) if (free.has(asset.id)) byYear.set(asset.inServiceOn.slice(0, 4), (byYear.get(asset.inServiceOn.slice(0, 4)) ?? 0n) + BigInt(asset.costMinor));
    for (const sum of byYear.values()) assert.ok(sum <= 2_500_000n, `набор ${round}: лимит года`);
  }
});

test("K2a, свойство покупки: расход IRPF + вычет = деловая часть цены; самоначисленная квота не меньше вычета (1 000 наборов)", () => {
  for (let round = 0; round < 1000; round++) {
    const next = generator(34000 + round);
    const base = BigInt(100 + next(1_000_000));
    const vat = base * 21n / 100n;
    const percent = next(3) === 0 ? 1 + next(99) : null;
    const regime = (["es_vat", "eu_reverse", "foreign_reverse", "no_invoice", "eu_charged"] as const)[next(5)];
    const document: PurchaseDocument = { key: "purchase:p", kind: "expense", title: "Proveedor", number: "F-1", date: "2026-11-10", supplier: null,
      minor: (base + vat).toString(), currency: "EUR", euro: null,
      vat: { baseMinor: base.toString(), vatMinor: vat.toString(), rate: "21", businessPercent: percent, receivedOn: null }, regime, basis: "invoice", compensation: null, asset: null, placed };
    const amount = regime === "es_vat" ? (base + vat).toString() : base.toString();
    const counted = purchaseAmounts(document, amount);
    const whole = BigInt(amount);
    const business = percent === null ? whole : (whole * BigInt(percent) + 50n) / 100n;
    const cost = BigInt(counted.costMinor);
    const deductible = BigInt(counted.deductibleMinor);
    // es_vat: the cost is the base of the business part — the same figure as the entry's base; base and IVA parts within a
    // cent of the business part of the price (each part rounded once).
    if (regime === "es_vat") {
      assert.equal(cost, BigInt(counted.baseMinor), `набор ${round}: расход ≠ база`);
      assert.ok(cost + deductible - business <= 1n && business - cost - deductible <= 1n, `набор ${round}: ${cost} + ${deductible} ≠ ${business}`);
    }
    else assert.equal(cost, business, `набор ${round}: ${regime}`);
    assert.ok(BigInt(counted.quotaMinor) >= deductible || regime === "es_vat", `набор ${round}: вычет больше квоты`);
    assert.ok(cost <= whole, `набор ${round}: расход больше цены`);
  }
});
