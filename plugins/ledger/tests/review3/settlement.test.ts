// Review 3 of the installed fixes (51ecb517): the owner's word is stronger than a guess; an archive payment without its
// bank line does not silently take another tax's debit; a later debit of any sum is not a candidate of every older
// obligation; a debit chosen below the estimate leaves the rest «требует сверки».
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink, type TaxObligation } from "../../src/core/taxes/settlement.ts";

const quarterly = (model: "303" | "130", quarter: number, dueOn: string, minor: string): TaxObligation =>
  ({ key: `${model}:2026:${quarter}`, model, year: 2026, quarter, filed: false, instalments: [{ opensOn: `${dueOn.slice(0, 8)}01`, dueOn, minor }] });
const debit = (id: string, date: string, minor: string): BankTaxDebit => ({ account: "es", id, date, minor });
const archive = (id: string, model: string, quarter: number, paidOn: string, minor: string): ArchiveTaxPayment =>
  ({ id, model, year: 2026, quarter, paidOn, minor, bank: null });
const settle = (obligations: TaxObligation[], bank: BankTaxDebit[], archives: ArchiveTaxPayment[] = [], links: TaxLink[] = []) =>
  settleTaxObligations({ obligations, bank, archive: archives, links });
const of = (result: ReturnType<typeof settle>, key: string) => result.obligations.find(row => row.key === key)!;

// Review 1 of the second queue, finding 4: an archive payment without its bank line is a guess — the owner's word wins,
// the likeness is said.
test("O1: слово владельца «18.10 — это II квартал», затем архив 303 III 210 € от 20.10 без связи — II оплачен словом с заметкой о сходстве; III оплачен архивом", () => {
  const result = settle([quarterly("303", 2, "2026-07-20", "21000"), quarterly("303", 3, "2026-10-20", "21000")], [debit("t1", "2026-10-18", "21000")],
    [archive("a3", "303", 3, "2026-10-20", "21000")], [{ obligation: "303:2026:2", debits: [{ account: "es", id: "t1" }] }]);
  assert.deepEqual([of(result, "303:2026:3").status, of(result, "303:2026:3").paidMinor], ["paid", "21000"]);
  const second = of(result, "303:2026:2");
  assert.deepEqual([second.status, second.paidMinor, second.candidates.map(row => row.id)], ["paid", "21000", []]);
  assert.equal(second.reason, "выбранное вами списание той же суммы и даты, что и платёж архива AEAT за 303:2026:3 без связи с выпиской, — проверьте, что это не он");
});

test("R-4b: архив 303 III 210 € от 19.10 без связи и 130 III 210 € со списанием 210 € от 20.10 — 130 «требует сверки», а не долг; списание не забрано молча", () => {
  const result = settle([quarterly("303", 3, "2026-10-20", "21000"), quarterly("130", 3, "2026-10-20", "21000")], [debit("d", "2026-10-20", "21000")],
    [archive("a3", "303", 3, "2026-10-19", "21000")]);
  assert.equal(of(result, "303:2026:3").status, "paid");
  assert.deepEqual([of(result, "130:2026:3").status, of(result, "130:2026:3").candidates.map(row => row.id)], ["review", ["d"]]);
  assert.deepEqual(result.debits, [{ account: "es", id: "d", obligation: null, twin: false }]);
  // Alone (no other tax of that sum): the bank line is the archive payment's own, as before.
  const alone = settle([quarterly("303", 3, "2026-10-20", "21000")], [debit("d", "2026-10-20", "21000")], [archive("a3", "303", 3, "2026-10-19", "21000")]);
  assert.deepEqual(alone.debits, [{ account: "es", id: "d", obligation: "303:2026:3", twin: true }]);
});

test("D1: 130 I кв. (229,90 €) не оплачен; 205 € 20.07 в окне 303 II — не кандидат 130 I: «не внесено»; 303 II «требует сверки»", () => {
  const result = settle([quarterly("130", 1, "2026-04-20", "22990"), quarterly("303", 2, "2026-07-20", "21000")], [debit("t2", "2026-07-20", "20500")]);
  assert.deepEqual([of(result, "130:2026:1").status, of(result, "130:2026:1").candidates], ["open", []]);
  assert.equal(of(result, "303:2026:2").status, "review");
  // A late debit that belongs to no window, or of exactly the sum asked, stays a candidate.
  const loose = settle([quarterly("130", 1, "2026-04-20", "22990")], [debit("t3", "2026-08-15", "20000")]);
  assert.equal(of(loose, "130:2026:1").status, "review");
});

test("C1: владелец выбрал списание 150 € для 130 III (оценка 229,90 €) — оплачено 150 €, остаток 79,90 € «требует сверки», не долг", () => {
  const result = settle([quarterly("130", 3, "2026-10-20", "22990")], [debit("t2", "2026-10-20", "15000")], [],
    [{ obligation: "130:2026:3", debits: [{ account: "es", id: "t2" }] }]);
  const own = of(result, "130:2026:3");
  assert.deepEqual([own.status, own.paidMinor, own.leftMinor, own.owner], ["review", "15000", "7990", "debits"]);
  assert.equal(own.reason, "выбранное списание меньше оценки Ledger на 79,90 €, поданная сумма не внесена — внесите результат подачи или отметьте «оплачено иначе»");
});
