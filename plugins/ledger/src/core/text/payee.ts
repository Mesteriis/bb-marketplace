// Words of a payment description that name the payee: shared by the ZenMoney matching and the subscriptions.

// Words that say how a payment was made or where, not to whom: they are dropped. Compared after transliteration, so
// Russian ones are written in Latin letters.
const serviceWords = new Set([
  "compra", "tarjeta", "tarj", "pago", "pagos", "card", "payment", "transfer", "transferencia", "recibo", "bizum", "adeudo",
  "cargo", "abono", "time", "com", "www", "http", "https", "del", "las", "los", "con", "por", "para", "the", "and", "mktp", "online",
  "internet", "oplata", "pokupka", "perevod", "karta", "karty", "operatsiya", "spisanie", "zachislenie", "zenmoney", "platezh",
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
 * Whether a text names a payee at all (small slice 13): one word at least that is no number or date part and no payment
 * word («PAGO 2026», «05.11», «Bizum», «Pago con tarjeta» name nothing; «SUPER 19», «Ivan Ejemplo» do). `shortest` — the
 * fewest signs such a word has (3 for a name a statement holds whole: «Pago Al» names nothing there).
 */
export function namesPayee(text: string, shortest = 1) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase("ru").replace(/[а-я]/gu, letter => cyrillic[letter] ?? letter)
    .replace(/['’`ʼ]/gu, "").split(/[^\p{L}\p{N}]+/u)
    .some(word => word.length >= shortest && !/^\d+$/u.test(word) && !serviceWords.has(word));
}

/**
 * Name words and kind words of a description. Whole names — two adjacent name words written together («burgerking») and
 * expanded abbreviations — match only exactly, so «Corte Fiel» is not «ECI» and «King Kebab» is not «BK».
 */
export function payeeWords(text: string) {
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
