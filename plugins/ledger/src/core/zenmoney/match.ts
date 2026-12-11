// Matching ZenMoney with what Ledger already knows: statement operations that may be the same payment, and the owner
// account a ZenMoney account most likely is.
import { namesPayee, payeeWords as words } from "../text/payee.ts";
const dayMs = 86_400_000;
// A date's day number, parsed once: a run of one sum compares every operation with every row of its window (small slice 14).
const dayNumbers = new Map<string, number>();
const dayNumber = (date: string) => {
  let day = dayNumbers.get(date);
  if (day === undefined) {
    day = Date.parse(`${date}T00:00:00Z`) / dayMs;
    dayNumbers.set(date, day);
  }
  return day;
};
/** Days from `from` to `to`: positive when `to` is later. */
const offset = (from: string, to: string) => dayNumber(to) - dayNumber(from);
const daysBetween = (a: string, b: string) => Math.abs(offset(a, b));

/**
 * The statement's day against ZenMoney's (small slice 13): ZenMoney keeps the day of the purchase, the bank posts it up to
 * a week later; one day earlier is allowed as before.
 */
export const statementWindow = { before: 1, after: 7 } as const;
/** A statement row's day `row` within the window of a ZenMoney day `zenmoney`. */
export const inWindow = (zenmoney: string, row: string) => {
  const days = offset(zenmoney, row);
  return days >= -statementWindow.before && days <= statementWindow.after;
};

/** Operations of the same account with the same amount and currency within the window; the nearest first. */
export function statementCandidates<T extends { id: string; date: string; minor: string; currency: string }>(
  operation: { date: string; minor: string; currency: string }, rows: readonly T[]): T[] {
  return rows.filter(row => row.minor === operation.minor && row.currency === operation.currency && inWindow(operation.date, row.date))
    .sort((a, b) => daysBetween(a.date, operation.date) - daysBetween(b.date, operation.date) || a.id.localeCompare(b.id));
}

/** Four-digit tails a ZenMoney account carries: its `syncID` entries, then four-digit groups of its title. */
export function lastDigits(account: { title: string; syncID: readonly string[] | null }) {
  const found: string[] = [];
  for (const value of account.syncID ?? []) {
    const digits = value.replace(/\D/gu, "");
    if (digits.length >= 4) found.push(digits.slice(-4));
  }
  for (const group of account.title.match(/\d{4,}/gu) ?? []) found.push(group.slice(-4));
  return [...new Set(found)];
}

export type LedgerChoice = { id: string; bank: string; mask: string | null; currencies: readonly string[]; closed: boolean };

/**
 * The owner account a ZenMoney account most likely is: the one with its currency and last four digits; without digits
 * that match any account, the only open account of its currency whose bank the title names. Cash and debts — none.
 */
export function suggestAccount(account: { type: string; currency: string | null; title: string; syncID: readonly string[] | null },
  ledger: readonly LedgerChoice[]): string | null {
  if (account.type === "cash" || account.type === "debt" || !account.currency) return null;
  const currency = account.currency;
  const withCurrency = ledger.filter(row => row.currencies.includes(currency));
  const tails = lastDigits(account);
  const byDigits = withCurrency.filter(row => row.mask !== null && tails.includes(row.mask.replace(/\D/gu, "").slice(-4)));
  if (byDigits.length) return byDigits.length === 1 && !byDigits[0].closed ? byDigits[0].id : null;
  const title = account.title.toLocaleLowerCase("ru");
  const byBank = withCurrency.filter(row => !row.closed && title.includes(row.bank.toLocaleLowerCase("ru")));
  return byBank.length === 1 ? byBank[0].id : null;
}

const spaced = (value: string) => value.toLocaleLowerCase("ru").replace(/\s+/gu, " ").trim();
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/**
 * A name ZenMoney gives («SUPER 19»; names are parted by « · ») the statement's description holds whole, case and spaces
 * aside, on word edges, five signs at least (small slice 13): a kind word with a number has no name word to share.
 */
function wholeName(zenmoney: string, statement: string) {
  const text = spaced(statement);
  // A name word of three signs at least: a payment word and two letters («Pago Al») name no payee (tails, money 3).
  return zenmoney.split("·").map(spaced).some(name => [...name].length >= 5 && namesPayee(name, 3)
    && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}($|[^\\p{L}\\p{N}])`, "u").test(text));
}

const sameWord = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * The payee ZenMoney names and a statement's description name the same place: they share a name word (or one starts the
 * other, four letters at least), and if both say what kind of place it is, they say the same kind.
 */
export function similarDescription(zenmoney: string, statement: string) {
  if (wholeName(zenmoney, statement)) return true;
  const ours = words(zenmoney);
  const theirs = words(statement);
  const named = ours.names.some(word => theirs.names.some(other => sameWord(word, other)))
    || ours.whole.some(word => theirs.whole.includes(word) || theirs.names.includes(word))
    || theirs.whole.some(word => ours.names.includes(word));
  if (!named) return false;
  return !ours.kinds.size || !theirs.kinds.size || [...ours.kinds].some(kind => theirs.kinds.has(kind));
}

const scripts = (text: string) => new Set([...text.matchAll(/\p{Script=Cyrillic}|\p{Script=Latin}/gu)]
  .map(match => /\p{Script=Cyrillic}/u.test(match[0]) ? "cyrillic" : "latin"));
/**
 * The two descriptions say a different payee (small slice 14): both name one, they are written in a shared alphabet and
 * are not alike, or they name different kinds of place. Descriptions in different alphabets (ZenMoney in Russian, the
 * bank's statement in English) or a nameless side say nothing either way.
 */
export function otherPayee(zenmoney: string, statement: string) {
  if (!namesPayee(zenmoney) || !namesPayee(statement)) return false;
  const ours = words(zenmoney);
  const theirs = words(statement);
  if (ours.kinds.size && theirs.kinds.size && ![...ours.kinds].some(kind => theirs.kinds.has(kind))) return true;
  const theirScripts = scripts(statement);
  // «й» is «y» here: the shared transliteration drops its mark first («Вайлдберриз» → vaildberriz, the bank writes Vayldberriz).
  const fold = (text: string) => text.replace(/й/gu, "y").replace(/Й/gu, "Y");
  return [...scripts(zenmoney)].some(script => theirScripts.has(script)) && !similarDescription(fold(zenmoney), fold(statement));
}

export type ZenmoneySide = {
  key: string; date: string; minor: string; currency: string; text: string;
  /** The ZenMoney account is synced with the bank (it has a syncID): small slice 14. */
  synced?: boolean;
  /** The operation's ZenMoney categories (tag ids): small slice 17's second guard. */
  tags?: readonly string[];
};

/**
 * A transfer between the owner's accounts (its sides are `<id>:out` / `<id>:in`) or an operation nothing names (no word but
 * numbers, dates and payment words — review 1 of small slice 13): no
 * description to compare (small slice 13). Its sure pair is the only candidate on both sides 0…+1 day later.
 */
export const plainSide = (side: Pick<ZenmoneySide, "key" | "text">) => /:(out|in)$/u.test(side.key) || !namesPayee(side.text);
const transferSide = (side: Pick<ZenmoneySide, "key">) => /:(out|in)$/u.test(side.key);
/**
 * The days a plain side's sure candidate may lie in: a transfer side between own accounts the purchases' posting window
 * (−1…+7; the bank may post a top-up paid by card as a purchase), a nameless operation 0…+1.
 */
const plainWindow = (side: ZenmoneySide, row: string) => {
  if (transferSide(side)) return inWindow(side.date, row);
  const days = offset(side.date, row);
  return days >= 0 && days <= 1;
};
export type StatementRow = { id: string; date: string; minor: string; currency: string; description: string };

/**
 * ZenMoney operations against statement rows of one account, for the whole batch at once. A row is a candidate with the
 * same amount and currency within the window (a day before to a week after); it is a sure one when the descriptions are
 * alike. Candidates form groups (a run of equal purchases, a metro ride a day): a group with as many rows as operations,
 * sure pair by pair in date order, is paired one to one; otherwise only a sure candidate that is the only one on both
 * sides is paired, the nearest day first. Any operation left with candidates is a doubt for the owner.
 *
 * On an account ZenMoney syncs with the bank (small slice 14) a run of one sum pairs day by day when no day has fewer rows
 * than operations, otherwise by the one best order-keeping alignment; see `dayPairs`.
 */
/**
 * The comparisons pairing made (rows looked at in operations' windows, cells of alignments): what the load test bounds,
 * since it does not depend on how busy the machine is (small slice 14).
 */
export const pairingWork = { compared: 0 };

export function pairStatements(zenmoney: readonly ZenmoneySide[], rows: readonly StatementRow[]) {
  const buckets = new Map<string, StatementRow[]>();
  for (const row of rows) {
    const bucket = `${row.minor}\u0000${row.currency}`;
    const list = buckets.get(bucket);
    if (list) list.push(row);
    else buckets.set(bucket, [row]);
  }
  // Rows by day, so an operation looks only at its window.
  for (const list of buckets.values()) list.sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
  const edges = new Map<string, Edge[]>();
  // A run repeats the same two texts thousands of times (tails, money 3): each pair of texts is compared once per call.
  const alike = new Map<string, Map<string, boolean>>();
  // Groups: union-find over operation keys and row ids («z:» and «r:» prefixes keep them apart).
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(node, root);
    return root;
  };
  const join = (a: string, b: string) => parent.set(find(a), find(b));
  // A window is a run of neighbouring rows of the bucket (rows by day): an operation joins the first row of its window, and
  // neighbouring rows of a window are chained once for the whole call — not every operation with every row (tails, money 3).
  const chained = new Map<StatementRow[], Uint8Array>();
  for (const side of zenmoney) {
    parent.set(`z:${side.key}`, `z:${side.key}`);
    const found: Edge[] = [];
    const plain = plainSide(side);
    let mine = alike.get(side.text);
    if (!mine) alike.set(side.text, mine = new Map());
    const similar = (statement: string) => {
      let found = mine!.get(statement);
      if (found === undefined) mine!.set(statement, found = similarDescription(side.text, statement));
      return found;
    };
    const list = buckets.get(`${side.minor}\u0000${side.currency}`) ?? [];
    const first = dayNumber(side.date) - statementWindow.before;
    let low = 0;
    for (let high = list.length; low < high;) {
      const middle = (low + high) >> 1;
      if (dayNumber(list[middle]!.date) < first) low = middle + 1;
      else high = middle;
    }
    let links = chained.get(list);
    if (!links) chained.set(list, links = new Uint8Array(list.length));
    let previous = -1;
    for (let at = low; at < list.length && offset(side.date, list[at]!.date) <= statementWindow.after; at += 1) {
      const row = list[at]!;
      pairingWork.compared += 1;
      if (!inWindow(side.date, row.date)) continue;
      const strong = plain ? plainWindow(side, row.date) : similar(row.description);
      found.push({ row, strong });
      if (!parent.has(`r:${row.id}`)) parent.set(`r:${row.id}`, `r:${row.id}`);
      if (previous < 0) join(`z:${side.key}`, `r:${row.id}`);
      else if (previous === at - 1 && !links[previous]) {
        join(`r:${list[previous]!.id}`, `r:${row.id}`);
        links[previous] = 1;
      } else if (previous !== at - 1) join(`r:${list[previous]!.id}`, `r:${row.id}`);
      previous = at;
    }
    edges.set(side.key, found);
  }
  const groups = new Map<string, { sides: ZenmoneySide[]; rows: Map<string, StatementRow> }>();
  const groupOf = (root: string) => {
    let group = groups.get(root);
    if (!group) groups.set(root, group = { sides: [] as ZenmoneySide[], rows: new Map<string, StatementRow>() });
    return group;
  };
  for (const side of zenmoney) groupOf(find(`z:${side.key}`)).sides.push(side);
  // Each row in some operation's window, once.
  for (const list of buckets.values()) for (const row of list) if (parent.has(`r:${row.id}`)) groupOf(find(`r:${row.id}`)).rows.set(row.id, row);
  const byDate = <T extends { date: string }>(key: (item: T) => string) => (a: T, b: T) => a.date.localeCompare(b.date) || key(a).localeCompare(key(b));
  const pairs = new Map<string, string>();
  const paired = new Set<string>();
  const take = (key: string, rowId: string) => {
    pairs.set(key, rowId);
    paired.add(rowId);
  };
  for (const { sides, rows: members } of groups.values()) {
    if (!members.size) continue;
    // Small slice 14: on an account ZenMoney syncs with the bank, an operation and a row that are each other's only candidate
    // in the whole window, the same day or a day apart, are a pair whatever their descriptions (a bank may write in another
    // language). A hand-kept account keeps the question.
    if (sides.length === 1 && members.size === 1) {
      const side = sides[0]!;
      const row = [...members.values()][0]!;
      // A sure edge (alike descriptions) is taken below as before; only an unsure one asks whether the payee differs.
      if (side.synced === true && daysBetween(row.date, side.date) <= 1 && !edges.get(side.key)![0]!.strong
        && !otherPayee(side.text, row.description)) {
        take(side.key, row.id);
        continue;
      }
    }
    const ordered = [...sides].sort(byDate(side => side.key));
    const lined = [...members.values()].sort(byDate(row => row.id));
    if (!ordered.some(plainSide) && ordered.length === lined.length && ordered.every((side, index) =>
      edges.get(side.key)!.some(edge => edge.strong && edge.row.id === lined[index].id))) {
      ordered.forEach((side, index) => take(side.key, lined[index].id));
      continue;
    }
    // A run: two operations and two rows at least (one of either is item 1's case above, or a question).
    const synced = ordered.length > 1 && lined.length > 1 && ordered.every(side => side.synced === true);
    const sameCategory = oneCategory(ordered);
    // Ход 2, п. 3 (review 2 of small slice 17): a nameless operation's «sure» edge is only its day window, not alike
    // descriptions — among operations of different categories it is as weak as a named one's pair by the day.
    // Weak only when an operation of another category also has that row in its window: between operations of one category the
    // choice cannot move spending.
    const tagsOf = (side: ZenmoneySide) => [...side.tags ?? []].sort().join("\u0000");
    const rivals = (side: ZenmoneySide, rowId: string) => ordered.some(other => other !== side && tagsOf(other) !== tagsOf(side)
      && edges.get(other.key)!.some(edge => edge.row.id === rowId));
    const sure = (side: ZenmoneySide, edge: Edge) => edge.strong
      && (sameCategory || transferSide(side) || !plainSide(side) || !rivals(side, edge.row.id));
    if (synced) {
      const byDay = dayPairs(ordered, lined, edges, sameCategory, sure);
      if (byDay) {
        for (const [key, rowId] of byDay) take(key, rowId);
        continue;
      }
    }
    // Unequal counts, named operations: the pairs every best alignment in date order shares (review 1 of small slice 13) —
    // an earlier purchase takes an earlier posting, the most pairs first, then the least days apart in total. On a synced
    // account every operation of the run takes part (small slice 14), over its sure candidates and the ones a day apart
    // whose descriptions say no other payee.
    // Small slice 17's guard takes away only what the alignment would have set by the day alone: the weak edges still compete
    // (review of small slice 17, item 1) — dropping them before the alignment would leave a rival's row free and make another
    // operation's pair the only one. So the guard never sets a pair 2d431b07 did not: a sure pair by alike descriptions and a
    // single candidate stay as they were.
    const weak = (side: ZenmoneySide, rowId: string) => !edges.get(side.key)!.some(edge => edge.row.id === rowId && sure(side, edge));
    const aligned = synced
      ? sureAlignment(ordered, lined, edges, (side, edge) => edge.strong
        || (daysBetween(edge.row.date, side.date) <= 1 && !otherPayee(side.text, edge.row.description)))
      : sureAlignment(ordered.filter(side => !plainSide(side)), lined, edges, (_, edge) => edge.strong);
    for (const [key, rowId] of aligned) {
      if (sameCategory || !synced || !weak(ordered.find(side => side.key === key)!, rowId)) take(key, rowId);
    }
    // Plain operations: the only free candidate in the window on both sides, the nearest day first. A run beyond the
    // alignment's bound stays questions here too (tails, money 3: 5 000 nameless × 5 000 rows took 14 s, for no pair).
    if (ordered.length * lined.length > alignmentCells) continue;
    const claimers = new Map<string, string[]>();
    for (const side of ordered) {
      for (const { row } of edges.get(side.key)!) {
        const list = claimers.get(row.id);
        if (list) list.push(side.key);
        else claimers.set(row.id, [side.key]);
      }
    }
    for (let distance = 0; distance <= Math.max(statementWindow.before, statementWindow.after); distance += 1) {
      for (let changed = true; changed;) {
        changed = false;
        const plain = ordered.filter(side => plainSide(side) && !pairs.has(side.key));
        for (const side of plain) {
          const choice = edges.get(side.key)!.filter(item => item.strong && !paired.has(item.row.id)
            && daysBetween(item.row.date, side.date) === distance);
          if (pairs.has(side.key) || choice.length !== 1) continue;
          if (edges.get(side.key)!.filter(item => plainWindow(side, item.row.date) && !paired.has(item.row.id)).length !== 1
            || claimers.get(choice[0].row.id)!.some(other => other !== side.key && !pairs.has(other))) continue;
          take(side.key, choice[0].row.id);
          changed = true;
        }
      }
    }
  }
  // An operation left without a pair that has a row of its sum in its window is a question with those rows — free ones, or,
  // when every one is taken by another operation, the taken ones (a run's posting may be its own): never «в выписке нет».
  const doubts = new Map<string, string[]>();
  for (const side of zenmoney) {
    if (pairs.has(side.key)) continue;
    const near = edges.get(side.key)!.map(item => item.row.id);
    const left = near.filter(id => !paired.has(id));
    const asked = (left.length ? left : near).sort();
    if (asked.length) doubts.set(side.key, asked);
  }
  return { pairs, doubts };
}

type Edge = { row: StatementRow; strong: boolean };
/**
 * Small slice 17, the second guard: the competing operations of a group of one sum name one category (their ZenMoney tags
 * are the same, none counting as one) — then a pair set by the day alone, not by alike descriptions, cannot move spending
 * between categories. Otherwise such a pair is a question.
 */
const oneCategory = (sides: readonly ZenmoneySide[]) => new Set(sides.map(side => [...side.tags ?? []].sort().join("\u0000"))).size <= 1;
const payeeText = (side: ZenmoneySide) => plainSide(side) ? "" : spaced(side.text);

/**
 * A run of one sum on a synced account (small slice 14) when every day has as many operations as rows: each day pairs in a
 * stable order (operation key against row id). A day may have more rows than operations if its rows read alike. A day
 * stays a question when its operations name different payees and its rows read differently too — there is something to
 * mix up — or when a pair's descriptions say another payee. Null when a day has fewer rows than operations.
 */
function dayPairs(sides: readonly ZenmoneySide[], rows: readonly StatementRow[], edges: ReadonlyMap<string, Edge[]>, sameCategory: boolean,
  sure: (side: ZenmoneySide, edge: Edge) => boolean) {
  const days = new Map<string, { sides: ZenmoneySide[]; rows: StatementRow[] }>();
  const day = (date: string) => {
    let found = days.get(date);
    if (!found) days.set(date, found = { sides: [], rows: [] });
    return found;
  };
  for (const side of sides) day(side.date).sides.push(side);
  for (const row of rows) day(row.date).rows.push(row);
  if ([...days.values()].some(item => item.sides.length > item.rows.length)) return null;
  const pairs = new Map<string, string>();
  for (const item of days.values()) {
    if (!item.sides.length) continue;
    const rowsDiffer = new Set(item.rows.map(row => spaced(row.description))).size > 1;
    // More rows than operations on a day (the rest of the day's operations come in another batch or a later sync): only
    // rows that read alike leave nothing to choose between.
    if (item.rows.length > item.sides.length && rowsDiffer) continue;
    if (rowsDiffer && new Set(item.sides.map(payeeText)).size > 1) continue;
    const fits = item.sides.every((side, index) => {
      const row = item.rows[index]!;
      return edges.get(side.key)!.some(edge => edge.row.id === row.id && sure(side, edge)) || (sameCategory && !otherPayee(side.text, row.description));
    });
    if (fits) item.sides.forEach((side, index) => pairs.set(side.key, item.rows[index]!.id));
  }
  return pairs;
}

/** The largest run the alignment compares (operations × rows): beyond it the run stays questions, memory stays bounded. */
const alignmentCells = 4_000_000;

/**
 * Pairs every best order-keeping alignment of operations and rows shares: the most pairs over accepted edges, then the least
 * days apart in total. An operation two best alignments pair differently, or one of them leaves alone, stays unpaired.
 */
function sureAlignment(sides: readonly ZenmoneySide[], rows: readonly StatementRow[], edges: ReadonlyMap<string, Edge[]>,
  accept: (side: ZenmoneySide, edge: Edge) => boolean) {
  const sure = new Map<string, string>();
  const n = sides.length;
  const m = rows.length;
  if (!n || !m || n * m > alignmentCells) return sure;
  pairingWork.compared += 2 * n * m;
  const index = new Map(rows.map((row, at) => [row.id, at]));
  const big = 1_000_000;
  const w = sides.map(side => {
    const weights = new Map<number, number>();
    for (const edge of edges.get(side.key)!) {
      const j = index.get(edge.row.id);
      if (j !== undefined && accept(side, edge)) weights.set(j, big - daysBetween(edge.row.date, side.date));
    }
    return weights;
  });
  const width = m + 1;
  // forward[i][j]: the best score of the first i operations against the first j rows; backward[i][j]: of the rest (kept
  // one line at a time, as each operation is checked).
  const forward = new Float64Array((n + 1) * width);
  for (let i = 0; i <= n; i += 1) for (let j = 0; j <= m; j += 1) {
    if (!i && !j) continue;
    let best = -Infinity;
    if (i) best = Math.max(best, forward[(i - 1) * width + j]!);
    if (j) best = Math.max(best, forward[i * width + j - 1]!);
    const weight = i && j ? w[i - 1]!.get(j - 1) : undefined;
    if (weight !== undefined) best = Math.max(best, forward[(i - 1) * width + j - 1]! + weight);
    forward[i * width + j] = best;
  }
  const best = forward[n * width + m]!;
  let next = new Float64Array(width);
  for (let j = m - 1; j >= 0; j -= 1) next[j] = next[j + 1]!;
  for (let i = n - 1; i >= 0; i -= 1) {
    // `next` is backward[i + 1]: check operation i, then compute backward[i].
    const used: number[] = [];
    let alone = false;
    for (let j = 0; j <= m; j += 1) {
      if (forward[i * width + j]! + next[j]! === best) alone = true;
      const weight = w[i]!.get(j);
      if (j < m && weight !== undefined && forward[i * width + j]! + weight + next[j + 1]! === best) used.push(j);
    }
    if (!alone && used.length === 1) sure.set(sides[i]!.key, rows[used[0]!]!.id);
    const line = new Float64Array(width);
    line[m] = next[m]!;
    for (let j = m - 1; j >= 0; j -= 1) {
      let value = Math.max(next[j]!, line[j + 1]!);
      const weight = w[i]!.get(j);
      if (weight !== undefined) value = Math.max(value, next[j + 1]! + weight);
      line[j] = value;
    }
    next = line;
  }
  return sure;
}
