// Small slice 14: pairing over 3 000 random histories — synced and hand-kept accounts, runs of one sum, transfers, named
// and nameless operations, postings up to a week later. Whatever the history: a row pairs at most once; a pair has the
// same sum and currency and lies within the window (−1…+7 days); the order operations and rows arrive in changes nothing;
// an unpaired operation with a row of its sum in its window is always a question (never «в выписке нет»).
// A seeded generator: a failure names its seed. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements, type StatementRow, type ZenmoneySide } from "../../src/core/zenmoney/match.ts";

function generator(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]! };
}

const day = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 86_400_000).toISOString().slice(0, 10);
const names = ["Mercadona", "Netflix", "SPOTIFY", "Яндекс Такси", "YANDEX TAXI", "Евгений К.", "Мария П.", "Перевод ZenMoney", "", "Bizum", "TMB"];
const statements = ["MERCADONA VALENCIA", "Transfer", "External bank transfer PAO Bank", "Internal transfer to contract 1111111111",
  "YANDEX.TAXI", "Bizum", "TMB Metro Barcelona", "Payment in Vayldberriz MOSCOW RU"];

function history(seed: number) {
  const random = generator(seed);
  const synced = random.next() < 0.6;
  const sums = ["-1000", "-2500", "-30000", "500000"].slice(0, 1 + random.int(4));
  const sides: ZenmoneySide[] = [];
  const rows: StatementRow[] = [];
  const count = 1 + random.int(14);
  for (let n = 0; n < count; n++) {
    const date = day(random.int(20));
    const minor = random.pick(sums);
    const currency = random.next() < 0.9 ? "EUR" : "RUB";
    const transfer = random.next() < 0.3;
    const key = transfer ? `t${n}:${random.next() < 0.5 ? "out" : "in"}` : `z${n}`;
    sides.push({ key, date, minor, currency, text: transfer ? "Перевод ZenMoney" : random.pick(names), synced });
    // Most operations have their posting 0…+7 days later; some none; some a second one.
    if (random.next() < 0.8) rows.push({ id: `r${n}`, date: day(Number(date.slice(8)) - 1 + random.int(10) - 1), minor, currency,
      description: random.pick(statements) });
    if (random.next() < 0.15) rows.push({ id: `x${n}`, date: day(random.int(22)), minor, currency, description: random.pick(statements) });
  }
  return { sides, rows, random };
}

function shuffled<T>(items: readonly T[], random: ReturnType<typeof generator>) {
  const copy = [...items];
  for (let at = copy.length - 1; at > 0; at--) {
    const other = random.int(at + 1);
    [copy[at], copy[other]] = [copy[other]!, copy[at]!];
  }
  return copy;
}

const daysFrom = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
const plain = (value: ReturnType<typeof pairStatements>) => ({ pairs: [...value.pairs].sort(), doubts: [...value.doubts].sort() });

test("свойство: 3 000 случайных историй — инъективно, та же сумма и валюта, в окне, порядок поступления не важен, нет ложного «в выписке нет»", () => {
  let pairsSeen = 0;
  let doubtsSeen = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const { sides, rows, random } = history(seed);
    const result = pairStatements(sides, rows);
    const byId = new Map(rows.map(row => [row.id, row]));
    const used = [...result.pairs.values()];
    assert.equal(new Set(used).size, used.length, `seed ${seed}: строка связана дважды`);
    for (const [key, rowId] of result.pairs) {
      const side = sides.find(item => item.key === key)!;
      const row = byId.get(rowId)!;
      assert.deepEqual([row.minor, row.currency], [side.minor, side.currency], `seed ${seed}: ${key} ⇄ ${rowId} другой суммы`);
      const days = daysFrom(side.date, row.date);
      assert.ok(days >= -1 && days <= 7, `seed ${seed}: ${key} ⇄ ${rowId} вне окна (${days})`);
      assert.ok(!result.doubts.has(key), `seed ${seed}: ${key} и связан, и вопрос`);
    }
    for (const side of sides) {
      if (result.pairs.has(side.key)) continue;
      const near = rows.some(row => row.minor === side.minor && row.currency === side.currency
        && daysFrom(side.date, row.date) >= -1 && daysFrom(side.date, row.date) <= 7);
      assert.equal(result.doubts.has(side.key), near, `seed ${seed}: ${side.key} — ${near ? "строка в окне есть, а вопроса нет" : "вопрос без строки"}`);
    }
    assert.deepEqual(plain(pairStatements(shuffled(sides, random), shuffled(rows, random))), plain(result), `seed ${seed}: порядок изменил итог`);
    pairsSeen += result.pairs.size;
    doubtsSeen += result.doubts.size;
  }
  // The generator really makes both: links and questions.
  assert.ok(pairsSeen > 3000 && doubtsSeen > 1000, `связей ${pairsSeen}, вопросов ${doubtsSeen}`);
});

// Review of small slice 14, item 3: the property above checks the result's shape, not that the pairs are right. Against a
// known truth (`truth-history.ts`): the share of pairs with a row that is not the operation's own and reads differently.
// The literals are the counts of 3 000 histories at this build, so a change that pairs more wrongly — or simply less —
// fails. The same histories against build e138b79b (before small slice 14): synced 5 782 pairs, 22 wrong; hand-kept
// 3 949 pairs, 16 wrong. Mutations it catches (measured): `otherPayee` never true — synced wrong 523; the same-day pair
// without the ±1 day limit — 251. A day's pairs in reverse order (239) is not claimed: the bank numbers its rows itself, so
// the order within a day carries next to nothing (review of small slice 16, item 5).
test("свойство против известной правды: 3 000 историй — неверных пар (чужая строка с другим описанием) не больше, чем у этой сборки", async () => {
  const { wrongPairs } = await import("./truth-history.ts");
  const total = wrongPairs(3000, pairStatements);
  assert.ok(total.synced.wrong <= 237 && total.synced.pairs >= 7705, `синхронизируемые: ${JSON.stringify(total.synced)}`);
  assert.ok(total.manual.wrong <= 16 && total.manual.pairs >= 3949, `ручные: ${JSON.stringify(total.manual)}`);
});

// Small slice 17, item 3: plausible sums (most with kopecks, a few fixed prices shared across payees), twenty payees with
// their ZenMoney categories, some banks naming nobody («Card payment RU»), one operation in seven named by nobody in ZenMoney
// (review of small slice 17, item 1). Measured on 3 000 months, synced accounts:
//   2d431b07 (no guard): 61 242 pairs, 229 wrong, 324 into another category;
//   bb73685f (guard before the alignment): 58 330, 229, 71 — and 51 pairs 2d431b07 did not set, 19 of them into another category;
//   this build (guard after it): 58 363, 229, 73 — no pair 2d431b07 did not set.
// Hand-kept accounts: 13 731 pairs, 1 wrong, 13 into another category on all three. The thresholds hold this build.
test("свойство на правдоподобных суммах: 3 000 месяцев — пар в чужую категорию не больше, чем у этой сборки (324 → 73 → 36)", async () => {
  const { plausibleWrongPairs } = await import("./plausible-history.ts");
  const total = plausibleWrongPairs(3000, pairStatements);
  // Ход 2, п. 3: a nameless operation's pair by the day window among operations of other categories is a question — 37 pairs
  // in another category fewer (73 → 36); 325 pairs set by the day and key order become questions (58 363 → 58 038).
  assert.ok(total.synced.otherCategory <= 36 && total.synced.wrong <= 229 && total.synced.pairs >= 58038, `синхронизируемые: ${JSON.stringify(total.synced)}`);
  assert.ok(total.manual.otherCategory <= 13 && total.manual.wrong <= 1 && total.manual.pairs >= 13731, `ручные: ${JSON.stringify(total.manual)}`);
});

// Review of small slice 17, item 1: the guard only takes pairs away. Without tags (one category for all) it is silent —
// the behaviour of 2d431b07; with them every pair set is one set without them.
test("свойство: страж категорий только снимает пары — с тегами ⊆ без тегов, 3 000 месяцев", async () => {
  const { plausibleHistory } = await import("./plausible-history.ts");
  let extra = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const history = plausibleHistory(seed);
    const bare = pairStatements(history.sides.map(({ tags: _, ...side }) => side), history.rows).pairs;
    for (const [key, rowId] of pairStatements(history.sides, history.rows).pairs) if (bare.get(key) !== rowId) extra += 1;
  }
  assert.equal(extra, 0);
});
