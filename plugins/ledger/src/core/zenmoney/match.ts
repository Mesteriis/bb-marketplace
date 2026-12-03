// Matching ZenMoney with what Ledger already knows: statement operations that may be the same payment, and the owner
// account a ZenMoney account most likely is.
const dayMs = 86_400_000;
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / dayMs;

export const duplicateWindowDays = 1;

/** Operations of the same account with the same amount and currency, one day apart at most; the nearest first. */
export function statementCandidates<T extends { id: string; date: string; minor: string; currency: string }>(
  operation: { date: string; minor: string; currency: string }, rows: readonly T[]): T[] {
  return rows.filter(row => row.minor === operation.minor && row.currency === operation.currency
    && daysBetween(row.date, operation.date) <= duplicateWindowDays)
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

// Words that say how a payment was made or where, not to whom: they are dropped. Compared after transliteration, so
// Russian ones are written in Latin letters.
const serviceWords = new Set([
  "compra", "tarjeta", "tarj", "pago", "pagos", "card", "payment", "transfer", "transferencia", "recibo", "bizum", "adeudo",
  "cargo", "abono", "time", "com", "www", "http", "https", "del", "las", "los", "con", "por", "para", "the", "and", "mktp", "online",
  "internet", "oplata", "pokupka", "perevod", "karta", "karty", "operatsiya", "spisanie", "zachislenie", "zenmoney",
  // Cities and countries banks print after the payee.
  "barcelona", "madrid", "valencia", "sevilla", "malaga", "bilbao", "zaragoza", "alicante", "palma", "girona", "tarragona",
  "moscow", "moskva", "voronezh", "sankt", "peterburg", "petersburg", "spb", "kazan", "novosibirsk", "ekaterinburg",
  "esp", "espana", "spain", "rus", "russia", "rossiya", "rossia",
]);
// Words that say what kind of place it is. They never make two descriptions alike on their own, and when both sides
// name a kind, the kinds must agree («Яндекс Еда» is not «Яндекс Такси»).
const kindWords = new Set([
  "bar", "cafe", "cafeteria", "kafe", "coffee", "kofe", "restaurante", "restaurant", "restoran", "farmacia", "pharmacy", "apteka", "hotel", "otel",
  "supermercado", "supermarket", "super", "tienda", "shop", "store", "magazin", "eats", "eda", "taxi", "taksi", "trip", "gasolinera",
  "gas", "station", "azs", "parking", "parkovka", "market", "mercado",
]);
const cyrillic: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e",
  ю: "yu", я: "ya",
};
/** Short names banks print for well-known payees, as the whole name (two words written together). */
const abbreviations: Record<string, string> = { amzn: "amazon", eci: "corteingles", bk: "burgerking", mcd: "mcdonalds" };
/** Usual spellings of a known name brought to one («Макдоналдс» → mcdonalds). */
const aliases: Record<string, string> = { makdonalds: "mcdonalds" };
/** One spelling for sounds transliteration writes two ways («yandeks» and «yandex», «taksi» and «taxi»). */
const canonical = (word: string) => word.replace(/ks/gu, "x").replace(/kh/gu, "h");

/**
 * Name words and kind words of a description. Whole names — two adjacent name words written together («burgerking») and
 * expanded abbreviations — match only exactly, so «Corte Fiel» is not «ECI» and «King Kebab» is not «BK».
 */
function words(text: string) {
  const latin = text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("ru").replace(/[а-я]/gu, letter => cyrillic[letter] ?? letter);
  // An apostrophe joins its word («McDonald's» → «mcdonalds»).
  const raw = latin.replace(/['’`ʼ]/gu, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(word => aliases[word] ?? word);
  const names = new Set<string>();
  const whole = new Set<string>();
  const kinds = new Set<string>();
  raw.forEach((word, index) => {
    const expanded = abbreviations[word];
    if (expanded) {
      whole.add(expanded);
      return;
    }
    // Two-letter parts count here («Mc Donalds» → «mcdonalds»), not as names of their own.
    const part = (item: string) => /^\p{L}{2,}$/u.test(item) && !serviceWords.has(item) && !kindWords.has(item);
    if (index && part(word) && part(raw[index - 1])) whole.add(canonical(raw[index - 1] + word));
    if (word.length < 3 || /^\d+$/u.test(word) || serviceWords.has(word)) return;
    if (kindWords.has(word) || kindWords.has(canonical(word))) kinds.add(canonical(word));
    else names.add(canonical(word));
  });
  return { names: [...names], whole: [...whole], kinds };
}

const sameWord = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/**
 * The payee ZenMoney names and a statement's description name the same place: they share a name word (or one starts the
 * other, four letters at least), and if both say what kind of place it is, they say the same kind.
 */
export function similarDescription(zenmoney: string, statement: string) {
  const ours = words(zenmoney);
  const theirs = words(statement);
  const named = ours.names.some(word => theirs.names.some(other => sameWord(word, other)))
    || ours.whole.some(word => theirs.whole.includes(word) || theirs.names.includes(word))
    || theirs.whole.some(word => ours.names.includes(word));
  if (!named) return false;
  return !ours.kinds.size || !theirs.kinds.size || [...ours.kinds].some(kind => theirs.kinds.has(kind));
}

export type ZenmoneySide = { key: string; date: string; minor: string; currency: string; text: string };
export type StatementRow = { id: string; date: string; minor: string; currency: string; description: string };

/**
 * ZenMoney operations against statement rows of one account, for the whole batch at once. A row is a candidate with the
 * same amount and currency one day apart at most; it is a sure one when the descriptions are alike. Candidates form
 * groups (a run of equal purchases, a metro ride a day): a group with as many rows as operations, sure pair by pair in
 * date order, is paired one to one; otherwise only a sure candidate that is the only one on both sides is paired. Any
 * operation left with candidates is a doubt for the owner.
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
      if (daysBetween(row.date, side.date) > duplicateWindowDays) continue;
      const strong = similarDescription(side.text, row.description);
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
    if (ordered.length === lined.length && ordered.every((side, index) =>
      edges.get(side.key)!.some(edge => edge.strong && edge.row.id === lined[index].id))) {
      ordered.forEach((side, index) => {
        pairs.set(side.key, lined[index].id);
        paired.add(lined[index].id);
      });
      continue;
    }
    // Unequal counts: pair what is unambiguous, the same day first, then a day apart — an operation with one sure row
    // left at that distance, which has no other operation at that distance. Repeated until nothing more pairs.
    for (const distance of [0, 1]) {
      for (let changed = true; changed;) {
        changed = false;
        const open = (side: ZenmoneySide) => edges.get(side.key)!.filter(item => item.strong && !paired.has(item.row.id)
          && daysBetween(item.row.date, side.date) === distance);
        const sides = ordered.filter(side => !pairs.has(side.key));
        const claims = new Map<string, number>();
        for (const side of sides) for (const item of open(side)) claims.set(item.row.id, (claims.get(item.row.id) ?? 0) + 1);
        for (const side of sides) {
          const choice = open(side);
          if (choice.length !== 1 || claims.get(choice[0].row.id) !== 1) continue;
          pairs.set(side.key, choice[0].row.id);
          paired.add(choice[0].row.id);
          changed = true;
        }
      }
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
