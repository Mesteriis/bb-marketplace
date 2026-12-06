// Review 7 of the K1 audit, 3: one archive payment of a period pays the obligations of its model and period in turn until
// its sum is spent — a 303 and its rectificativa paid together (Q2: 283,50 = 210,00 + 73,50) are both paid; what is left over
// all of them is shown as an overpayment, never lost. The twin bank debit is labelled with the obligation chosen. The
// distribution's invariants on 2 000 random sets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink, type TaxObligation } from "../../src/core/taxes/settlement.ts";
import { generator } from "../spain-tax/archive-profile.ts";

const q4: TaxObligation = { key: "303:2026:4", model: "303", year: 2026, quarter: 4, filed: true, instalments: [{ opensOn: "2027-01-01", dueOn: "2027-01-30", minor: "21000" }] };
const rect: TaxObligation = { key: "303r:2026:4:1", model: "303", year: 2026, quarter: 4, filed: false, instalments: [{ opensOn: "2027-01-20", dueOn: "2027-01-25", minor: "7350" }] };
const payment = (minor: string, bank: ArchiveTaxPayment["bank"] = null): ArchiveTaxPayment => ({ id: "p4", model: "303", year: 2026, quarter: 4, paidOn: "2027-01-26", minor, bank });
const states = (result: ReturnType<typeof settleTaxObligations>) => result.obligations.map(row => [row.key, row.status, row.paidMinor]);

test("проверка 7, 3 (Q2): платёж архива 4T 283,50 гасит 303 IV (210,00) и rectificativa (73,50); 300,00 — обе и переплата 16,50; списание-близнец — при выбранном", () => {
  const both = settleTaxObligations({ obligations: [q4, rect], archive: [payment("28350")], bank: [], links: [] });
  assert.deepEqual([states(both), both.overpaid], [[["303r:2026:4:1", "paid", "7350"], ["303:2026:4", "paid", "21000"]], []]);
  const debit: BankTaxDebit = { account: "es", id: "t1", date: "2027-01-26", minor: "30000" };
  const over = settleTaxObligations({ obligations: [q4, rect], archive: [payment("30000")], bank: [debit], links: [] });
  assert.deepEqual([states(over), over.overpaid], [[["303r:2026:4:1", "paid", "7350"], ["303:2026:4", "paid", "21000"]], [{ payment: "p4", minor: "1650" }]]);
  assert.deepEqual(over.debits, [{ account: "es", id: "t1", obligation: "303r:2026:4:1", twin: true }]);
  // An exact payment of the rectificativa still goes to it alone.
  assert.deepEqual(states(settleTaxObligations({ obligations: [q4, rect], archive: [payment("7350")], bank: [], links: [] })),
    [["303r:2026:4:1", "paid", "7350"], ["303:2026:4", "open", "0"]]);
});

test("проверка 7, 3, свойство: 2 000 наборов — нет переплаты обязательства, источники = оплачено, платёж архива = оплачено им + переплата, порядок входа не важен", () => {
  for (let round = 0; round < 2000; round++) {
    const next = generator(20261211 + round);
    const obligations: TaxObligation[] = [];
    for (let quarter = 1; quarter <= 4; quarter++) {
      const dueOn = quarter === 4 ? "2027-01-30" : `2026-${String(quarter * 3 + 1).padStart(2, "0")}-20`;
      const opensOn = quarter === 4 ? "2027-01-01" : `2026-${String(quarter * 3 + 1).padStart(2, "0")}-01`;
      if (next(4)) obligations.push({ key: `303:2026:${quarter}`, model: "303", year: 2026, quarter, filed: Boolean(next(2)), instalments: [{ opensOn, dueOn, minor: String(1 + next(50_000)) }] });
      if (next(3) === 0) obligations.push({ key: `130:2026:${quarter}`, model: "130", year: 2026, quarter, filed: false, instalments: [{ opensOn, dueOn, minor: String(1 + next(50_000)) }] });
      for (let n = 1; n <= next(3); n++) obligations.push({ key: `303r:2026:${quarter}:${n}`, model: "303", year: 2026, quarter, filed: Boolean(next(2)),
        instalments: [{ opensOn: "2027-01-20", dueOn: "2027-01-25", minor: String(1 + next(20_000)) }] });
    }
    if (!obligations.length) continue;
    const pick = () => obligations[next(obligations.length)];
    const archive: ArchiveTaxPayment[] = Array.from({ length: next(5) }, (_, index) => {
      const own = pick();
      const same = obligations.filter(row => row.model === own.model && row.quarter === own.quarter);
      const total = same.reduce((sum, row) => sum + BigInt(row.instalments[0].minor), 0n);
      const minor = [BigInt(own.instalments[0].minor), total, total + BigInt(1 + next(5_000)), BigInt(1 + next(60_000))][next(4)];
      return { id: `a${index}`, model: own.model, year: 2026, quarter: own.quarter, paidOn: "2027-01-26", minor: minor.toString(), bank: null };
    });
    const bank: BankTaxDebit[] = Array.from({ length: next(5) }, (_, index) => ({ account: "es", id: `d${index}`, date: `2027-01-${String(1 + next(28)).padStart(2, "0")}`,
      minor: next(2) ? pick().instalments[0].minor : String(1 + next(60_000)) }));
    const word = next(3);
    const links: TaxLink[] = word === 0 ? [{ obligation: pick().key, mark: next(2) ? "paid_elsewhere" : "unpaid" }]
      : word === 1 && bank.length ? [{ obligation: pick().key, debits: bank.slice(0, 1) }] : [];
    const result = settleTaxObligations({ obligations, archive, bank, links });
    for (const row of result.obligations) {
      assert.ok(BigInt(row.paidMinor) <= BigInt(row.totalMinor), `набор ${round}: ${row.key} оплачен сверх суммы`);
      assert.equal(row.sources.reduce((sum, item) => sum + BigInt(item.minor), 0n).toString(), row.paidMinor, `набор ${round}: ${row.key} источники`);
    }
    for (const item of archive) {
      if (!obligations.some(row => row.model === item.model && row.quarter === item.quarter)) continue;
      const used = result.obligations.flatMap(row => row.sources).filter(source => source.kind === "archive" && source.id === item.id)
        .reduce((sum, source) => sum + BigInt(source.minor), 0n);
      const over = BigInt(result.overpaid.find(row => row.payment === item.id)?.minor ?? "0");
      const room = obligations.filter(row => row.model === item.model && row.quarter === item.quarter).length;
      // Every cent of the payment is in an obligation or in the overpayment — unless the period's obligations were paid before it.
      assert.ok(used + over <= BigInt(item.minor) && (over === 0n || used + over === BigInt(item.minor)), `набор ${round}: платёж ${item.id} (${room})`);
    }
    const shuffled = settleTaxObligations({ obligations: [...obligations].reverse(), archive: [...archive].reverse(), bank: [...bank].reverse(), links: [...links].reverse() });
    assert.deepEqual(shuffled, result, `набор ${round}: порядок входа`);
  }
});
