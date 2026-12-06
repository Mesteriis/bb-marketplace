// Review 1 of the second queue, finding 4: a debit Ledger offered as a candidate, chosen by the owner, settles the term — an
// archive payment without its bank line is a guess and does not outweigh the owner's word. Literals of probe t1 B1, then a
// property on seeded random sets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink, type TaxObligation } from "../../src/core/taxes/settlement.ts";

const quarterly = (model: "303" | "130", quarter: number, minor: string, filed = false): TaxObligation => {
  const dueOn = quarter === 4 ? "2027-01-30" : `2026-${String(quarter * 3 + 1).padStart(2, "0")}-20`;
  return { key: `${model}:2026:${quarter}`, model, year: 2026, quarter, filed, instalments: [{ opensOn: `${dueOn.slice(0, 8)}01`, dueOn, minor }] };
};

test("B1: архив 303 III 210 € от 19.10 без связи; 130 III 210 €; владелец выбирает списание 20.10 для 130 — 130 оплачен, 303 оплачен архивом", () => {
  const bank: BankTaxDebit[] = [{ account: "A", id: "d1", date: "2026-10-20", minor: "21000" }];
  const archive: ArchiveTaxPayment[] = [{ id: "p1", model: "303", year: 2026, quarter: 3, paidOn: "2026-10-19", minor: "21000", bank: null }];
  const obligations = [quarterly("303", 3, "21000"), quarterly("130", 3, "21000")];
  const before = settleTaxObligations({ obligations, bank, archive, links: [] });
  const offered = before.obligations.find(row => row.key === "130:2026:3")!;
  assert.deepEqual([offered.status, offered.candidates.map(row => row.id)], ["review", ["d1"]]);
  const after = settleTaxObligations({ obligations, bank, archive, links: [{ obligation: "130:2026:3", debits: [{ account: "A", id: "d1" }] }] });
  const own = after.obligations.find(row => row.key === "130:2026:3")!;
  assert.deepEqual([own.status, own.paidMinor, own.leftMinor, own.owner], ["paid", "21000", "0", "debits"]);
  assert.equal(own.reason, "выбранное вами списание той же суммы и даты, что и платёж архива AEAT за 303:2026:3 без связи с выпиской, — проверьте, что это не он");
  assert.deepEqual(after.obligations.find(row => row.key === "303:2026:3")!.status, "paid");
  assert.deepEqual(after.debits, [{ account: "A", id: "d1", obligation: "130:2026:3", twin: false }]);
});

test("меньшее списание, подача не внесена: срок оплачен частично — остаток назван", () => {
  const after = settleTaxObligations({ obligations: [quarterly("130", 3, "30000")], archive: [],
    bank: [{ account: "A", id: "d1", date: "2026-10-18", minor: "22010" }], links: [{ obligation: "130:2026:3", debits: [{ account: "A", id: "d1" }] }] });
  const own = after.obligations[0];
  assert.deepEqual([own.status, own.paidMinor, own.leftMinor], ["review", "22010", "7990"]);
  assert.equal(own.reason, "выбранное списание меньше оценки Ledger на 79,90 €, поданная сумма не внесена — внесите результат подачи или отметьте «оплачено иначе»");
});

let seed = 1;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
const day = (offset: number) => new Date(Date.parse("2026-04-01T00:00:00Z") + offset * 86_400_000).toISOString().slice(0, 10);
const sums = ["21000", "22990", "15000", "10000", "5000"];

test("свойство: любое списание из кандидатов срока, выбранное владельцем, — источник этого срока: оплачен или оплачен частично с остатком", () => {
  let checked = 0;
  for (let set = 1; set <= 2000; set++) {
    seed = set;
    const obligations: TaxObligation[] = [];
    for (const model of ["303", "130"] as const) for (const quarter of [1, 2, 3]) if (rnd() < 0.6) obligations.push(quarterly(model, quarter, pick(sums), rnd() < 0.3));
    const bank: BankTaxDebit[] = Array.from({ length: Math.floor(rnd() * 6) }, (_, i) => ({ account: pick(["A", "B"]), id: `d${i}`, date: day(Math.floor(rnd() * 300)), minor: pick(sums) }));
    const archive: ArchiveTaxPayment[] = obligations.length ? Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => {
      const own = pick(obligations);
      return { id: `p${i}`, model: own.model, year: 2026, quarter: own.quarter, paidOn: day(Math.floor(rnd() * 300)), minor: pick(sums), bank: null };
    }) : [];
    const before = settleTaxObligations({ obligations, bank, archive, links: [] });
    for (const row of before.obligations) for (const candidate of row.candidates) {
      const links: TaxLink[] = [{ obligation: row.key, debits: [{ account: candidate.account, id: candidate.id }] }];
      const after = settleTaxObligations({ obligations, bank, archive, links });
      const own = after.obligations.find(item => item.key === row.key)!;
      const used = after.debits.find(item => item.account === candidate.account && item.id === candidate.id)!;
      assert.equal(used.obligation, row.key, `set ${set} ${row.key} ${candidate.id}`);
      assert.ok(own.status === "paid" || (BigInt(own.paidMinor) > 0n && BigInt(own.leftMinor) > 0n), `set ${set} ${row.key} ${own.status}`);
      checked++;
    }
  }
  assert.ok(checked > 500, String(checked));
});
