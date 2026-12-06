// Review 2 of the installed fixes: one distribution of every tax payment over every obligation (the cases of q1, q3, q4,
// q7 and p4 as literals), and its properties on random inputs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink, type TaxObligation } from "../../src/core/taxes/settlement.ts";

const quarterly = (model: "303" | "130", year: number, quarter: number, opensOn: string, dueOn: string, minor: string, filed = false): TaxObligation =>
  ({ key: `${model}:${year}:${quarter}`, model, year, quarter, filed, instalments: [{ opensOn, dueOn, minor }] });
const annual = (year: number, first: string, second: string): TaxObligation => ({ key: `100:${year}`, model: "100", year, quarter: null, filed: false,
  instalments: [{ earliest: `${year + 1}-04-01`, opensOn: `${year + 1}-05-31`, dueOn: `${year + 1}-06-30`, minor: first },
    { earliest: `${year + 1}-07-01`, opensOn: `${year + 1}-10-06`, dueOn: `${year + 1}-11-05`, minor: second }] });
const q3 = quarterly("303", 2026, 3, "2026-10-01", "2026-10-20", "21000");
const q2 = quarterly("303", 2026, 2, "2026-07-01", "2026-07-20", "21000");
const q4 = quarterly("303", 2026, 4, "2027-01-01", "2027-01-30", "21000");
const a130 = quarterly("130", 2026, 3, "2026-10-01", "2026-10-20", "22990");
// The second instalment of 100 for 2025 only (the first paid long ago): 210 € or 400 € due 05.11.2026.
const second = (minor: string): TaxObligation => ({ key: "100:2025", model: "100", year: 2025, quarter: null, filed: false,
  instalments: [{ opensOn: "2026-10-06", earliest: "2026-07-01", dueOn: "2026-11-05", minor }] });
let serial = 0;
const debit = (date: string, minor: string, account = "es"): BankTaxDebit => ({ account, id: `d${++serial}`, date, minor });
const archived = (model: string, quarter: number | null, paidOn: string, minor: string, bank: ArchiveTaxPayment["bank"] = null, year = 2026): ArchiveTaxPayment =>
  ({ id: `a${++serial}`, model, year, quarter, paidOn, minor, bank });
const settle = (obligations: TaxObligation[], bank: BankTaxDebit[] = [], archive: ArchiveTaxPayment[] = [], links: TaxLink[] = []) =>
  settleTaxObligations({ obligations, bank, archive, links });
const states = (result: ReturnType<typeof settle>) => result.obligations.map(row => [row.key, row.status, row.paidMinor, row.leftMinor]);

test("q1: 303 оплачен точной суммой в общем с 130 окне — 303 оплачен; 130, оплаченный не той суммой, — «требует сверки», а не «вероятно уплачен»", () => {
  const exact = debit("2026-10-20", "21000");
  const other = debit("2026-10-19", "15000");
  const result = settle([a130, q3], [other, exact]);
  assert.deepEqual(states(result), [["130:2026:3", "review", "0", "22990"], ["303:2026:3", "paid", "21000", "0"]]);
  assert.deepEqual(result.obligations[0].candidates.map(row => row.id), [other.id]);
  // 130 not paid at all: 303 still paid by its exact debit; 130 has no candidate — a debt by its deadline.
  assert.deepEqual(states(settle([a130, q3], [debit("2026-10-20", "21000")])), [["130:2026:3", "open", "0", "22990"], ["303:2026:3", "paid", "21000", "0"]]);
});

test("q1: оплата 303 через 20 дней после срока — кандидат «требует сверки», не оплачено и не долг", () => {
  const result = settle([q3], [debit("2026-11-09", "21000")]);
  assert.deepEqual(states(result), [["303:2026:3", "review", "0", "21000"]]);
  assert.equal(result.obligations[0].reason, "налоговое списание после срока — возможно, поздняя оплата");
});

test("q4: платёж 130 в архиве и его строка в выписке — один платёж; 303 на 2 000 € и на ту же сумму 2 872,21 € не оплачен", () => {
  for (const [minor, link] of [["200000", false], ["287221", false], ["200000", true]] as const) {
    const twin = debit("2026-10-20", "287221");
    const result = settle([quarterly("130", 2026, 3, "2026-10-01", "2026-10-20", "287221"), quarterly("303", 2026, 3, "2026-10-01", "2026-10-20", minor)],
      [twin], [archived("130", 3, "2026-10-20", "287221", link ? { account: "es", operationId: twin.id } : null)]);
    // Review 3: an archive payment with no linked line whose sum is also exactly another tax's — the line may be either:
    // that tax «требует сверки» with it as candidate, not paid and not a debt. Linked, or of another sum, it is the archive's.
    const doubt = minor === "287221" && !link;
    assert.deepEqual(states(result), [["130:2026:3", "paid", "287221", "0"], ["303:2026:3", doubt ? "review" : "open", "0", minor]], `${minor} ${link}`);
    assert.deepEqual(result.debits, [{ account: "es", id: twin.id, obligation: doubt ? null : "130:2026:3", twin: !doubt }]);
  }
});

test("q3 A: 303 III и второй взнос 100 по 210 €, одно списание 03.11 — оба «требуют сверки»", () => {
  assert.deepEqual(states(settle([q3, second("21000")], [debit("2026-11-03", "21000")])),
    [["303:2026:3", "review", "0", "21000"], ["100:2025", "review", "0", "21000"]]);
});

test("q3 B, B′: одно списание 610 € или 300 € в окнах 303 (210) и 100 (400) — оба «требуют сверки», ответ один для всех читателей", () => {
  for (const minor of ["61000", "30000"]) {
    assert.deepEqual(states(settle([q3, second("40000")], [debit("2026-10-25", minor)])),
      [["303:2026:3", "review", "0", "21000"], ["100:2025", "review", "0", "40000"]], minor);
  }
});

test("q3 C, q7: модель 100 целиком одним списанием 29.06 — оплачена, второго взноса в ноябре нет; по взносам в срок — тоже", () => {
  assert.deepEqual(states(settle([annual(2026, "307755", "205170")], [debit("2027-06-29", "512925")])), [["100:2026", "paid", "512925", "0"]]);
  assert.deepEqual(states(settle([annual(2026, "307755", "205170")], [debit("2027-06-29", "307755"), debit("2027-11-04", "205170")])),
    [["100:2026", "paid", "512925", "0"]]);
  // Only the first instalment paid: the second is simply still to pay (no doubt).
  assert.deepEqual(states(settle([annual(2026, "307755", "205170")], [debit("2027-06-29", "307755")])), [["100:2026", "open", "307755", "205170"]]);
  // Paid in May, when the return is filed: inside the campaign.
  assert.deepEqual(states(settle([annual(2026, "307755", "205170")], [debit("2027-05-10", "512925")])), [["100:2026", "paid", "512925", "0"]]);
});

test("q3 D, E, F, F′: позже окна — «требует сверки»; до окна — ничего; больше оценки или поданного — «требует сверки», без гашения", () => {
  assert.deepEqual(states(settle([q3], [debit("2027-01-23", "21000")])), [["303:2026:3", "review", "0", "21000"]]);
  assert.deepEqual(states(settle([q3], [debit("2026-09-19", "21000")])), [["303:2026:3", "open", "0", "21000"]]);
  assert.deepEqual(states(settle([q3], [debit("2026-10-19", "25000")])), [["303:2026:3", "review", "0", "21000"]]);
  assert.deepEqual(states(settle([{ ...q3, filed: true }], [debit("2026-10-19", "25000")])), [["303:2026:3", "review", "0", "21000"]]);
});

test("q3 G, G′, G″: архив 100 € и банк 110 € — оплачен; архив и его близнец — один платёж; IV квартал на ту же сумму не оплачен", () => {
  assert.deepEqual(states(settle([q3], [debit("2026-10-19", "11000")], [archived("303", 3, "2026-10-19", "10000")])), [["303:2026:3", "paid", "21000", "0"]]);
  assert.deepEqual(states(settle([q3], [debit("2026-10-19", "21000")], [archived("303", 3, "2026-10-19", "21000")])), [["303:2026:3", "paid", "21000", "0"]]);
  assert.deepEqual(states(settle([q3, q4], [debit("2026-10-19", "21000")], [archived("303", 3, "2026-10-19", "21000")])),
    [["303:2026:3", "paid", "21000", "0"], ["303:2026:4", "open", "0", "21000"]]);
});

test("q3 H: II квартал просрочен и III по 210 €, одно списание 18.10 — оба «требуют сверки»", () => {
  assert.deepEqual(states(settle([q2, q3], [debit("2026-10-18", "21000")])), [["303:2026:2", "review", "0", "21000"], ["303:2026:3", "review", "0", "21000"]]);
});

test("q3 K, K′: архив 303 III и его близнец; взнос 100 на 400 € — не оплачен; на ту же сумму 210 € — «требует сверки» (проверка 3)", () => {
  for (const [minor, status] of [["40000", "open"], ["21000", "review"]]) {
    assert.deepEqual(states(settle([q3, second(minor)], [debit("2026-10-19", "21000")], [archived("303", 3, "2026-10-19", "21000")])),
      [["303:2026:3", "paid", "21000", "0"], ["100:2025", status, "0", minor]], minor);
  }
});

test("p4: 100 € и 110 € в окне — набор с точной суммой — оплачен; чужие 450 € рядом с точными 1 000 € — 1 000 €; архив 1 € на оценке — остаток «требует сверки»", () => {
  assert.deepEqual(states(settle([q3], [debit("2026-10-10", "10000"), debit("2026-10-15", "11000")])), [["303:2026:3", "paid", "21000", "0"]]);
  const thousand = quarterly("303", 2026, 3, "2026-10-01", "2026-10-20", "100000");
  assert.deepEqual(states(settle([thousand], [debit("2026-10-12", "45000"), debit("2026-10-18", "100000")])), [["303:2026:3", "paid", "100000", "0"]]);
  const result = settle([q3], [], [archived("303", 3, "2026-10-19", "100")]);
  assert.deepEqual(states(result), [["303:2026:3", "review", "100", "20900"]]);
  // A filed result paid in part by the archive: the rest is a debt.
  assert.deepEqual(states(settle([{ ...q3, filed: true }], [], [archived("303", 3, "2026-10-19", "100")])), [["303:2026:3", "open", "100", "20900"]]);
});

test("слово владельца: выбранное списание гасит срок, «оплачено иначе» — оплачен, «не оплачено» — долг без кандидатов", () => {
  const late = debit("2026-11-09", "21000");
  assert.deepEqual(states(settle([q3], [late], [], [{ obligation: "303:2026:3", debits: [{ account: "es", id: late.id }] }])), [["303:2026:3", "paid", "21000", "0"]]);
  assert.deepEqual(states(settle([q3], [late], [], [{ obligation: "303:2026:3", mark: "paid_elsewhere" }])), [["303:2026:3", "paid", "21000", "0"]]);
  const unpaid = settle([q3], [late], [], [{ obligation: "303:2026:3", mark: "unpaid" }]);
  assert.deepEqual(states(unpaid), [["303:2026:3", "open", "0", "21000"]]);
  assert.deepEqual(unpaid.obligations[0].candidates, []);
  // H decided by the owner: the debit is the II quarter's; the III quarter is then a debt with no candidate.
  const shared = debit("2026-10-18", "21000");
  assert.deepEqual(states(settle([q2, q3], [shared], [], [{ obligation: "303:2026:2", debits: [{ account: "es", id: shared.id }] }])),
    [["303:2026:2", "paid", "21000", "0"], ["303:2026:3", "open", "0", "21000"]]);
});

// Properties on random inputs (a seeded generator: the same cases every run).
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
function caseOf(seed: number) {
  const next = random(seed);
  const pick = <T>(rows: readonly T[]) => rows[Math.floor(next() * rows.length)];
  const amounts = ["21000", "40000", "22990", "61000", "10000", "11000", "30000"];
  const obligations: TaxObligation[] = [];
  for (const [quarter, opensOn, dueOn] of [[1, "2026-04-01", "2026-04-20"], [2, "2026-07-01", "2026-07-20"], [3, "2026-10-01", "2026-10-20"]] as const) {
    if (next() < 0.7) obligations.push(quarterly("303", 2026, quarter, opensOn, dueOn, pick(amounts), next() < 0.3));
    if (next() < 0.5) obligations.push(quarterly("130", 2026, quarter, opensOn, dueOn, pick(amounts)));
  }
  if (next() < 0.5) obligations.push(annual(2025, pick(amounts), pick(amounts)));
  const days = ["2026-04-10", "2026-04-19", "2026-06-29", "2026-07-15", "2026-07-25", "2026-10-03", "2026-10-19", "2026-11-04", "2026-12-20"];
  const bank = Array.from({ length: Math.floor(next() * 7) }, (_, index) => ({ account: pick(["es", "es2"]), id: `r${index}`, date: pick(days), minor: pick(amounts) }));
  const archive = Array.from({ length: Math.floor(next() * 3) }, (_, index) => {
    const own = obligations.length ? pick(obligations) : quarterly("303", 2026, 3, "2026-10-01", "2026-10-20", "21000");
    const twin = bank.length && next() < 0.5 ? pick(bank) : null;
    return { id: `x${index}`, model: own.model, year: own.year, quarter: own.quarter, paidOn: twin?.date ?? pick(days), minor: twin?.minor ?? pick(amounts),
      bank: twin && next() < 0.5 ? { account: twin.account, operationId: twin.id } : null };
  });
  const links: TaxLink[] = obligations.length && bank.length && next() < 0.3 ? [{ obligation: pick(obligations).key, debits: [{ account: bank[0].account, id: bank[0].id }] }] : [];
  return { obligations, bank, archive, links, next };
}
const shuffle = <T>(rows: readonly T[], next: () => number) => {
  const copy = [...rows];
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(next() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
};

test("свойства на 3 000 случайных наборах: по списанию гашено не больше его суммы; ни одно списание не в двух обязательствах; порядок входа не важен", () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const { obligations, bank, archive, links, next } = caseOf(seed);
    const result = settleTaxObligations({ obligations, bank, archive, links });
    const byDebit = new Map<string, Set<string>>();
    const sums = new Map<string, bigint>();
    for (const row of result.obligations) {
      assert.ok(BigInt(row.paidMinor) <= BigInt(row.totalMinor), `seed ${seed}: paid above the total`);
      assert.equal(BigInt(row.paidMinor) + BigInt(row.leftMinor), BigInt(row.totalMinor), `seed ${seed}`);
      for (const source of row.sources) {
        if (source.kind !== "auto" && source.kind !== "owner") continue;
        byDebit.set(source.id, (byDebit.get(source.id) ?? new Set()).add(row.key));
        sums.set(source.id, (sums.get(source.id) ?? 0n) + BigInt(source.minor));
      }
      // A paid or partly paid obligation is never also a candidate holder of a debit something else took.
      // (A twin of an archive payment may be a candidate: the owner chose it for another obligation — a conflict to resolve.)
      for (const candidate of row.candidates) {
        const ref = result.debits.find(item => item.id === candidate.id && item.account === candidate.account)!;
        assert.ok(ref.obligation === null || ref.twin, `seed ${seed}`);
      }
    }
    for (const [id, keys] of byDebit) {
      assert.equal(keys.size, 1, `seed ${seed}: ${id} pays ${[...keys]}`);
      const own = bank.find(row => `${row.account}:${row.id}` === id)!;
      assert.ok(sums.get(id)! <= BigInt(own.minor), `seed ${seed}: ${id} pays more than its amount`);
    }
    // A twin of an archive payment pays nothing by the bank.
    for (const row of result.debits.filter(item => item.twin)) assert.ok(!byDebit.has(`${row.account}:${row.id}`), `seed ${seed}`);
    const again = settleTaxObligations({ obligations: shuffle(obligations, next), bank: shuffle(bank, next), archive: shuffle(archive, next), links: shuffle(links, next) });
    assert.deepEqual(again, result, `seed ${seed}: the order of the input changed the result`);
  }
});

test("бюджет: строка «требует сверки» в месяце «сегодня» — «срок прошёл», а не «просрочено»", async () => {
  const { mandatoryMonth } = await import("../../src/core/budget/mandatory.ts");
  const { dues, quarterly: due, bank: paid } = await import("./dues.ts");
  const taxes = dues([due("303", 2026, 3, "2026-10-20", "21000")], { bank: [paid("2026-10-19", "25000")] });
  const month = mandatoryMonth({ month: "2026-12", today: "2026-12-03", categories: [], recurring: [], taxes, credits: [] });
  assert.deepEqual(month.ES.rows.map(row => [row.key, row.status, row.note?.split(".")[0]]), [["303:2026-10-20", "review", "Срок 20"]]);
  assert.match(month.ES.rows[0].note!, /^Срок 20\.10\.2026 прошёл\. Требует сверки/u);
});
