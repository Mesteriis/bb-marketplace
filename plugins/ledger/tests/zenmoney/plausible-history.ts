// Small slice 17, item 3: histories with plausible sums whose truth is known. Twenty payees, each with its ZenMoney
// category (tag); most sums carry kopecks and differ, a few payees charge a fixed price (the metro, a subscription, a
// coffee) that repeats within a day and across payees. Some banks write a payee's name in Latin letters, others only «Card
// payment» — there nothing tells two equal sums apart but the day. A share of ZenMoney's operations names nobody («Оплата
// 05.11»: a payment the owner did not fill in; review of small slice 17, item 1). Each statement row knows the ZenMoney
// operation it is, or none. Synthetic data only.
import type { StatementRow, ZenmoneySide } from "../../src/core/zenmoney/match.ts";
import { generator } from "./truth-history.ts";

/** `price` — a fixed sum in kopecks the payee charges; `bank` — the statement's text, or null when the bank names nobody. */
const payees: { zenmoney: string; bank: string | null; tag: string; price?: string }[] = [
  { zenmoney: "Пятёрочка", bank: "PYATEROCHKA 1452 MOSCOW RU", tag: "groceries" },
  { zenmoney: "Перекрёсток", bank: null, tag: "groceries" },
  { zenmoney: "ВкусВилл", bank: "VKUSVILL 233 MOSCOW RU", tag: "groceries" },
  { zenmoney: "Магнит", bank: null, tag: "groceries" },
  { zenmoney: "Аптека Ригла", bank: "APTEKA RIGLA MOSCOW RU", tag: "pharmacy" },
  { zenmoney: "Горздрав", bank: null, tag: "pharmacy" },
  { zenmoney: "Яндекс Такси", bank: "YANDEX.TAXI MOSCOW RU", tag: "transport" },
  { zenmoney: "Метро", bank: null, tag: "transport", price: "-6500" },
  { zenmoney: "Ситидрайв", bank: null, tag: "transport" },
  { zenmoney: "Кофейня Даблби", bank: "DOUBLEB COFFEE MOSCOW RU", tag: "cafe", price: "-25000" },
  { zenmoney: "Шоколадница", bank: null, tag: "cafe", price: "-25000" },
  { zenmoney: "Теремок", bank: null, tag: "cafe" },
  { zenmoney: "WILDBERRIES · Вайлдберриз", bank: "Payment in Vayldberriz MOSCOW RU", tag: "marketplace" },
  { zenmoney: "Ozon", bank: null, tag: "marketplace" },
  { zenmoney: "Netflix", bank: "NETFLIX.COM AMSTERDAM NL", tag: "subscriptions", price: "-79900" },
  { zenmoney: "Яндекс Плюс", bank: null, tag: "subscriptions", price: "-39900" },
  { zenmoney: "МТС", bank: null, tag: "phone", price: "-39900" },
  { zenmoney: "Спортмастер", bank: "SPORTMASTER MOSCOW RU", tag: "sport" },
  { zenmoney: "Леруа Мерлен", bank: null, tag: "home" },
  { zenmoney: "Читай-город", bank: null, tag: "books" },
];

export type PlausibleHistory = { sides: ZenmoneySide[]; rows: StatementRow[]; owner: Map<string, string | null>; tag: Map<string, string>;
  own: Map<string, string>; synced: boolean };

const day = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 86_400_000).toISOString().slice(0, 10);

/** One account's month: 20–60 operations; a fifth of the sums is a fixed price, the rest carry kopecks. */
export function plausibleHistory(seed: number): PlausibleHistory {
  const random = generator(seed);
  const synced = random.next() < 0.6;
  const sides: ZenmoneySide[] = [];
  const rows: StatementRow[] = [];
  const owner = new Map<string, string | null>();
  const tag = new Map<string, string>();
  const own = new Map<string, string>();
  const count = 20 + random.int(41);
  const ids = [...Array(count + 10).keys()].sort(() => random.next() - 0.5);
  const rowId = () => `r${ids.pop()}`;
  const sumOf = (payee: (typeof payees)[number]) => payee.price && random.next() < 0.9 ? payee.price
    : `-${(1000 + random.int(500_000)).toString()}`;
  for (let n = 0; n < count; n++) {
    const payee = random.pick(payees);
    const date = day(random.int(28));
    const minor = sumOf(payee);
    const key = `z${n}`;
    // About one in seven named by nobody in ZenMoney: its category is still the payee's (the owner tagged it).
    const nameless = random.next() < 0.15;
    const text = nameless ? `Оплата ${date.slice(8)}.${date.slice(5, 7)}` : payee.zenmoney;
    sides.push({ key, date, minor, currency: "RUB", text, synced, tags: [payee.tag] });
    tag.set(key, payee.tag);
    const description = payee.bank ?? "Card payment RU";
    own.set(key, description);
    // A synced account posts the same day or the next; a hand-kept one up to three days later. Some rows are not in yet.
    if (random.next() < 0.9) {
      const id = rowId();
      rows.push({ id, date: day(Number(date.slice(8)) - 1 + random.int(synced ? 2 : 4)), minor, currency: "RUB", description });
      owner.set(id, key);
    }
  }
  // Payments ZenMoney never saw.
  for (let n = random.int(4); n > 0; n--) {
    const payee = random.pick(payees);
    const id = rowId();
    rows.push({ id, date: day(random.int(29)), minor: sumOf(payee), currency: "RUB", description: payee.bank ?? "Card payment RU" });
    owner.set(id, null);
  }
  return { sides, rows, owner, tag, own, synced };
}

/**
 * Over `histories` months: all pairs, wrong ones (a row that is not the operation's own and reads differently from it —
 * the measure of small slice 14) and the harmful ones among them (the row's own operation has another category: the
 * month's spending moves between categories), by synced and hand-kept accounts.
 */
export function plausibleWrongPairs(histories: number, pair: (sides: ZenmoneySide[], rows: StatementRow[]) => { pairs: ReadonlyMap<string, string> }) {
  const total = { synced: { pairs: 0, wrong: 0, otherCategory: 0 }, manual: { pairs: 0, wrong: 0, otherCategory: 0 } };
  for (let seed = 1; seed <= histories; seed++) {
    const history = plausibleHistory(seed);
    const byId = new Map(history.rows.map(row => [row.id, row]));
    const bucket = total[history.synced ? "synced" : "manual"];
    for (const [key, rowId] of pair(history.sides, history.rows).pairs) {
      bucket.pairs += 1;
      const truth = history.owner.get(rowId);
      if (truth === key) continue;
      if (byId.get(rowId)!.description !== history.own.get(key)) bucket.wrong += 1;
      // A row nobody in ZenMoney made, or another operation's of another category.
      if (truth === null || truth === undefined || history.tag.get(truth) !== history.tag.get(key)) bucket.otherCategory += 1;
    }
  }
  return total;
}
