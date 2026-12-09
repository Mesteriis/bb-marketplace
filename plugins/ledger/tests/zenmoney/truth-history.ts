// Histories whose truth is known (review of small slice 14, item 3): each statement row knows the ZenMoney operation it
// is — or none (a payment ZenMoney never saw). Descriptions as they are in life: ZenMoney names the payee in Russian (or as
// the shop writes itself), the bank's statement in Latin letters with its own words; a transfer has no name on either side.
// Row ids carry no order of ZenMoney's (the bank numbers its rows itself). Synthetic data only.
import type { StatementRow, ZenmoneySide } from "../../src/core/zenmoney/match.ts";

const payees = [
  { zenmoney: "Пятёрочка", statement: "PYATEROCHKA 1452 MOSCOW RU" },
  { zenmoney: "Аптека Ригла", statement: "APTEKA RIGLA MOSCOW RU" },
  { zenmoney: "Яндекс Такси", statement: "YANDEX.TAXI MOSCOW RU" },
  { zenmoney: "WILDBERRIES · Вайлдберриз", statement: "Payment in Vayldberriz MOSCOW RU" },
  { zenmoney: "Кофейня Даблби", statement: "DOUBLEB COFFEE MOSCOW RU" },
  { zenmoney: "Mercadona", statement: "MERCADONA VALENCIA ES" },
  { zenmoney: "Netflix", statement: "NETFLIX.COM AMSTERDAM NL" },
  { zenmoney: "Спортмастер", statement: "SPORTMASTER MOSCOW RU" },
];
const transferTexts = ["Transfer to own account", "Перевод между своими счетами"];
/** A few sums the payees share: equal sums of different payees on one day are what makes a wrong pair possible. */
const sums = ["-35000", "-120000", "-49900", "-250000"];

export type TruthHistory = { sides: ZenmoneySide[]; rows: StatementRow[]; owner: Map<string, string | null>; own: Map<string, string>; synced: boolean };

export function generator(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  // A small seed's first draws are small: warm up.
  for (let n = 0; n < 20; n++) next();
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]! };
}

const day = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 86_400_000).toISOString().slice(0, 10);

/** One account's history: `owner` — the row's operation (null — none); `own` — an operation's own row's description. */
export function truthHistory(seed: number): TruthHistory {
  const random = generator(seed);
  const synced = random.next() < 0.6;
  const sides: ZenmoneySide[] = [];
  const rows: StatementRow[] = [];
  const owner = new Map<string, string | null>();
  const own = new Map<string, string>();
  const ids = [...Array(40).keys()].sort(() => random.next() - 0.5);
  const rowId = () => `r${ids.pop()}`;
  const count = 1 + random.int(10);
  for (let n = 0; n < count; n++) {
    const date = day(random.int(14));
    const minor = random.pick(sums);
    const transfer = random.next() < 0.2;
    const payee = random.pick(payees);
    const key = transfer ? `t${n}:out` : `z${n}`;
    sides.push({ key, date, minor, currency: "RUB", text: transfer ? "" : payee.zenmoney, synced });
    const description = transfer ? random.pick(transferTexts) : payee.statement;
    own.set(key, description);
    // A synced account posts the same day or the next; a hand-kept one up to three days later. Some rows are not in yet.
    if (random.next() < 0.85) {
      const id = rowId();
      rows.push({ id, date: day(Number(date.slice(8)) - 1 + random.int(synced ? 2 : 4)), minor, currency: "RUB", description });
      owner.set(id, key);
    }
  }
  // Payments ZenMoney never saw, of the sums the others have.
  for (let n = random.int(3); n > 0; n--) {
    const id = rowId();
    rows.push({ id, date: day(random.int(15)), minor: random.pick(sums), currency: "RUB", description: random.pick(payees).statement });
    owner.set(id, null);
  }
  return { sides, rows, owner, own, synced };
}

/**
 * Pairs with a row that is not the operation's own and reads differently from it (an equal description is harmless: the
 * owner sees the same text, the category stays with the same payee), against all pairs — by synced and hand-kept accounts.
 */
export function wrongPairs(histories: number, pair: (sides: ZenmoneySide[], rows: StatementRow[]) => { pairs: ReadonlyMap<string, string> }) {
  const total = { synced: { pairs: 0, wrong: 0 }, manual: { pairs: 0, wrong: 0 } };
  for (let seed = 1; seed <= histories; seed++) {
    const history = truthHistory(seed);
    const byId = new Map(history.rows.map(row => [row.id, row]));
    const bucket = total[history.synced ? "synced" : "manual"];
    for (const [key, rowId] of pair(history.sides, history.rows).pairs) {
      bucket.pairs += 1;
      if (history.owner.get(rowId) !== key && byId.get(rowId)!.description !== history.own.get(key)) bucket.wrong += 1;
    }
  }
  return total;
}
