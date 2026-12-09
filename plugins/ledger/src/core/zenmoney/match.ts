// Matching ZenMoney with what Ledger already knows: statement operations that may be the same payment, and the owner
// account a ZenMoney account most likely is.
import { namesPayee, payeeWords as words } from "../text/payee.ts";
const dayMs = 86_400_000;
/** Days from `from` to `to`: positive when `to` is later. */
const offset = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs;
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
  return zenmoney.split("·").map(spaced).some(name => [...name].length >= 5 && namesPayee(name)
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

export type ZenmoneySide = { key: string; date: string; minor: string; currency: string; text: string };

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
 */
export function pairStatements(zenmoney: readonly ZenmoneySide[], rows: readonly StatementRow[]) {
  const buckets = new Map<string, StatementRow[]>();
  for (const row of rows) {
    const bucket = `${row.minor}\u0000${row.currency}`;
    buckets.set(bucket, [...buckets.get(bucket) ?? [], row]);
  }
  const edges = new Map<string, { row: StatementRow; strong: boolean }[]>();
  const strongBy = new Map<string, string[]>();
  // Groups: union-find over operation keys and row ids («z:» and «r:» prefixes keep them apart).
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(node, root);
    return root;
  };
  const join = (a: string, b: string) => parent.set(find(a), find(b));
  for (const side of zenmoney) {
    parent.set(`z:${side.key}`, `z:${side.key}`);
    const found = [];
    for (const row of buckets.get(`${side.minor}\u0000${side.currency}`) ?? []) {
      if (!inWindow(side.date, row.date)) continue;
      const strong = plainSide(side) ? plainWindow(side, row.date) : similarDescription(side.text, row.description);
      found.push({ row, strong });
      if (!parent.has(`r:${row.id}`)) parent.set(`r:${row.id}`, `r:${row.id}`);
      join(`z:${side.key}`, `r:${row.id}`);
      if (strong) strongBy.set(row.id, [...strongBy.get(row.id) ?? [], side.key]);
    }
    edges.set(side.key, found);
  }
  const groups = new Map<string, { sides: ZenmoneySide[]; rows: Map<string, StatementRow> }>();
  for (const side of zenmoney) {
    const root = find(`z:${side.key}`);
    const group = groups.get(root) ?? { sides: [] as ZenmoneySide[], rows: new Map<string, StatementRow>() };
    group.sides.push(side);
    for (const { row } of edges.get(side.key)!) group.rows.set(row.id, row);
    groups.set(root, group);
  }
  const byDate = <T extends { date: string }>(key: (item: T) => string) => (a: T, b: T) => a.date.localeCompare(b.date) || key(a).localeCompare(key(b));
  const pairs = new Map<string, string>();
  const paired = new Set<string>();
  for (const { sides, rows: members } of groups.values()) {
    if (!members.size) continue;
    const ordered = [...sides].sort(byDate(side => side.key));
    const lined = [...members.values()].sort(byDate(row => row.id));
    if (!ordered.some(plainSide) && ordered.length === lined.length && ordered.every((side, index) =>
      edges.get(side.key)!.some(edge => edge.strong && edge.row.id === lined[index].id))) {
      ordered.forEach((side, index) => {
        pairs.set(side.key, lined[index].id);
        paired.add(lined[index].id);
      });
      continue;
    }
    // Unequal counts: pair what is unambiguous, the nearest day first — an operation with one sure free row at that
    // distance, which no other unpaired operation claims at that distance. Repeated until nothing more pairs.
    const distanceOf = new Map<string, number>();
    for (let distance = 0; distance <= Math.max(statementWindow.before, statementWindow.after); distance += 1) {
      for (let changed = true; changed;) {
        changed = false;
        const open = (side: ZenmoneySide) => edges.get(side.key)!.filter(item => item.strong && !paired.has(item.row.id)
          && daysBetween(item.row.date, side.date) === distance);
        const sides = ordered.filter(side => !pairs.has(side.key));
        // A named operation's sure row is held only by other named ones: a plain one's claim is no evidence against it.
        const claims = new Map<string, number>();
        const named = new Map<string, number>();
        for (const side of sides) for (const item of open(side)) {
          claims.set(item.row.id, (claims.get(item.row.id) ?? 0) + 1);
          if (!plainSide(side)) named.set(item.row.id, (named.get(item.row.id) ?? 0) + 1);
        }
        for (const side of sides) {
          const choice = open(side);
          if (pairs.has(side.key) || choice.length !== 1) continue;
          if (!plainSide(side) && named.get(choice[0].row.id) !== 1) continue;
          // A plain operation: the only free candidate in its window, which no other unpaired operation has as a candidate.
          if (plainSide(side) && (edges.get(side.key)!.filter(item => plainWindow(side, item.row.date) && !paired.has(item.row.id)).length !== 1
            || sides.some(other => other !== side && !pairs.has(other.key)
              && edges.get(other.key)!.some(item => item.row.id === choice[0].row.id)))) continue;
          pairs.set(side.key, choice[0].row.id);
          paired.add(choice[0].row.id);
          distanceOf.set(side.key, distance);
          changed = true;
        }
      }
    }
    // A pair a day or more apart whose row another operation left unpaired also claims is not sure: one posting for two
    // purchases is the owner's question for both (small slice 13).
    const unpaired = ordered.filter(side => !pairs.has(side.key));
    for (const side of ordered) {
      const rowId = pairs.get(side.key);
      if (rowId === undefined || !distanceOf.get(side.key)) continue;
      if (!unpaired.some(other => edges.get(other.key)!.some(item => item.strong && item.row.id === rowId))) continue;
      pairs.delete(side.key);
      paired.delete(rowId);
    }
  }
  const doubts = new Map<string, string[]>();
  for (const side of zenmoney) {
    if (pairs.has(side.key)) continue;
    const left = edges.get(side.key)!.filter(item => !paired.has(item.row.id)).map(item => item.row.id).sort();
    if (left.length) doubts.set(side.key, left);
  }
  return { pairs, doubts };
}
