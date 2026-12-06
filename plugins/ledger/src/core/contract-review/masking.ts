// Identifiers of a contract replaced with stable labels before any text reaches a model. After review 1 the principle is
// not «a list of formats» but three layers over the NORMALIZED text (line breaks, repeated and non-breaking spaces,
// soft hyphens and words hyphenated at a line end do not split an identifier; case does not matter):
//   1. labels by kind where the kind is recognized: e-mail, IBAN, SWIFT/BIC, passport, ИНН, NIE, NIF/CIF, DNI, phones,
//      addresses ([АДРЕС-n]: a street word or a postal code with a number);
//   2. the safety rule [НОМЕР-n]: any run that, without its separators (space, line break, dot, dash, slash, brackets),
//      keeps 7 or more digits in a row — with the letters glued to it — unless it is a date, a sum (a currency or a word
//      of money beside it), a percent or a term (days, months, years beside it);
//   3. strings of the contract itself in the format of a label are escaped first ([ТЕКСТ-n] holds the literal string),
//      so a label written in the contract never turns into a real value when shown.
// One value — one label, numbered by kind in the order of appearance; the table of labels never leaves Ledger. Names of
// the parties are NOT masked (a decision: the assessment needs them); addresses are recognized not always.

export type MaskKind = "ТЕКСТ" | "EMAIL" | "IBAN" | "SWIFT" | "PASSPORT" | "INN" | "NIE" | "NIF" | "DNI" | "PHONE" | "АДРЕС" | "НОМЕР";
/** Label → the original value as written in the contract. */
export type MaskLabels = Record<string, string>;

/** The text the rules read and, for each of its characters, the character of the original it came from. */
type Normalized = { text: string; origin: number[] };

/** Whitespace runs → one space (a line break if the run holds one), soft hyphens dropped, a word hyphenated at a line end
 * joined. */
export function normalizeForMask(source: string): Normalized {
  let text = "";
  const origin: number[] = [];
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "­") continue;
    if (char === "-" && /[\p{L}\d]/u.test(source[index - 1] ?? "")) {
      const rest = /^[ \t ]*\r?\n\s*/u.exec(source.slice(index + 1));
      if (rest && /[\p{L}\d]/u.test(source[index + 1 + rest[0].length] ?? "")) {
        index += rest[0].length;
        continue;
      }
    }
    if (/\s/u.test(char)) {
      // A run of whitespace is one character: a line break if it holds one (a group of digits may be split there).
      const breaks = char === "\n" || char === "\r";
      if (text.endsWith(" ") || text.endsWith("\n")) {
        if (breaks && text.endsWith(" ")) text = `${text.slice(0, -1)}\n`;
      } else {
        text += breaks ? "\n" : " ";
        origin.push(index);
      }
      continue;
    }
    text += char;
    origin.push(index);
  }
  return { text, origin };
}

type Span = { start: number; end: number; kind: MaskKind };
type Rule = { kind: MaskKind; pattern: RegExp; /** Capture group with the value; 0 — the whole match. */ group?: number;
  /** Extra check on the value (digits counted, a sum or date left alone). */ keep?(value: string, at: number, text: string): boolean;
  /** Cuts what the pattern took too far (an IBAN's length by its country, a word after it). */ trim?(value: string): string };

/** A separator inside a run of digits: spaces, a line break, a dash or a dot — but a dot that ends a sentence («456.\n1.
 * Services») never joins the number of the next clause. */
const SEP = "(?:\\.\\s(?!\\d{1,3}(?:\\.\\d{1,3})*\\.?\\s\\p{Lu}\\p{L})|\\s\\.(?=\\d)|[\\s\\-]{1,2}|\\.|)";
const digitsOf = (value: string) => value.replace(/\D/gu, "").length;
const letter = "A-Za-zА-Яа-яЁё";
/** Case-insensitive spelling of a word without the `i` flag (it would also loosen `\p{Lu}`). */
const ci = (word: string) => [...word].map(char => char.toLowerCase() === char.toUpperCase() ? char.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&")
  : `[${char.toLowerCase()}${char.toUpperCase()}]`).join("");

const moneyAfter = /^\s?(?:,\d{1,2})?\s?(?:€|\$|£|₽|(?:eur|euros?|usd|rub|gbp|chf|d[oó]lares|dollars?)(?![\p{L}])|руб|рубл|евро|долл)/iu;
const moneyBefore = /(?:€|\$|£|₽|(?<![\p{L}])(?:eur|usd|rub|gbp|chf)|сумм[аеуы]|importe|amount of)\s?$/iu;
const percentAfter = /^\s?(?:%|por ciento|percent|процент)/iu;
const termAfter = /^\s?(?:days?|d[ií]as|дн|месяц|months?|meses|years?|años|лет|года?|hours?|horas|час)/iu;
const datePattern = /^(?:\d{1,2}([./-])\d{1,2}\1\d{2,4}|\d{4}([./-])\d{1,2}\2\d{1,2})$/u;

/** A date, a sum, a percent or a term: numbers the assessment must read, never a label. */
export function protectedNumber(value: string, at: number, text: string) {
  if (datePattern.test(value)) return true;
  if (new RegExp(`[${letter}]`, "u").test(value)) return false;
  const after = text.slice(at + value.length, at + value.length + 24);
  const before = text.slice(Math.max(0, at - 24), at);
  return moneyAfter.test(after) || moneyBefore.test(before) || percentAfter.test(after) || termAfter.test(after);
}
const notProtected = (value: string, at: number, text: string) => !protectedNumber(value, at, text);

const streets = ["calle", "c/", "c.", "avda.", "avda", "av.", "avenida", "plaza", "pza.", "paseo", "carrer", "passeig", "rambla", "gran vía",
  "gran via", "camino", "ronda", "travesía", "ул.", "улица", "проспект", "пр-т", "пер.", "переулок", "шоссе", "бульвар", "наб."];
const streetWord = `(?<![\\p{L}])(?:${streets.map(ci).join("|")})`;
const addressTail = `(?:\\s*,\\s*(?:(?:${["д.", "дом", "кв.", "корп.", "стр.", "офис", "piso", "puerta", "suite", "apt.", "of."].map(ci).join("|")})\\s*\\d{1,5}[\\p{L}]?|\\d{1,2}\\s*[ºª°]\\s*[\\p{L}]{0,4}\\.?|\\d{5,6}(?:\\s+\\p{Lu}[\\p{Ll}]+){0,2}))*`;
const usStreet = "(?:Street|St\\.?|Avenue|Ave\\.?|Road|Rd\\.?|Boulevard|Blvd\\.?|Lane|Ln\\.?|Drive|Dr\\.?|Way)";

/** IBAN lengths of the usual countries; others up to 34. */
const ibanLengths: Record<string, number> = { ES: 24, DE: 22, FR: 27, IT: 27, PT: 25, GB: 22, IE: 22, NL: 18, BE: 16, AT: 20, CH: 21, LU: 20, PL: 28,
  SE: 24, DK: 18, FI: 18, NO: 15, CZ: 24, GR: 27, RO: 24, HU: 28, LT: 20, LV: 21, EE: 20, CY: 28, MT: 31, SI: 19, SK: 24, HR: 21, BG: 22, AD: 24 };
const ibanCountries = [...Object.keys(ibanLengths), "SA", "AE", "TR", "IL", "GE", "UA", "KZ", "MC", "SM", "LI", "IS", "AL", "RS", "ME", "MK", "BA",
  "MD", "AZ", "BH", "QA", "KW", "JO", "LB", "PK", "TN", "MU", "BR", "DO", "CR", "GT"].map(ci).join("|");
/** An IBAN as long as its country says, without a word that followed it. */
function ibanOnly(value: string) {
  const length = ibanLengths[value.slice(0, 2).toUpperCase()] ?? 34;
  let count = 0;
  let end = 0;
  for (let index = 0; index < value.length && count < length; index++) {
    if (/[A-Za-z0-9]/u.test(value[index])) {
      count += 1;
      end = index + 1;
    }
  }
  // A trailing group of letters after a separator is a word, not the account.
  return value.slice(0, end).replace(/(?:[\s.\-]+[A-Za-z]+)+$/u, "");
}

/** In order: what a later rule would also catch goes first. */
const rules: readonly Rule[] = [
  { kind: "ТЕКСТ", pattern: /\[[A-ZА-ЯЁ]{2,12}-\d{1,4}\]/gu },
  { kind: "EMAIL", pattern: /[A-Za-z0-9._%+-]+ ?@ ?[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu },
  { kind: "IBAN", pattern: new RegExp(`(?<![${letter}\\d])(?:${ibanCountries})[\\s\\-]{0,2}\\d{2}(?:${SEP}[A-Za-z0-9]){10,32}`, "gu"),
    trim: ibanOnly, keep: value => digitsOf(value) >= 10 },
  { kind: "SWIFT", pattern: new RegExp(`(?:${["swift", "bic", "бик swift"].map(ci).join("|")})(?:\\s*${ci("code")})?\\s*[:#]?\\s*([A-Za-z]{6}[A-Za-z0-9]{2}(?:[A-Za-z0-9]{3})?)(?![${letter}\\d])`, "gu"), group: 1 },
  { kind: "SWIFT", pattern: /(?<![A-Za-z\d])[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?(?![A-Za-z\d])/gu, keep: value => /\d|XXX$/u.test(value) },
  { kind: "PASSPORT", pattern: new RegExp(`(?:${["passport", "pasaporte", "паспорт"].map(ci).join("|")})[\\p{L}]*(?:\\s+(?:${["no.", "no", "nº", "n°", "number", "número", "серия и номер", "серия", "номер"].map(ci).join("|")}|№))?\\s*[:#№]?\\s*([A-ZА-Яa-zа-я]{0,3}[\\s\\-]?\\d(?:[\\s\\-]?\\d){4,11}[A-ZА-Яa-zа-я]?)(?![\\p{L}\\d])`, "gu"), group: 1 },
  { kind: "INN", pattern: /(?:ИНН|INN)(?:\/КПП)?\s*:?\s*(\d{12}|\d{10})(?!\d)/gu, group: 1 },
  { kind: "NIE", pattern: new RegExp(`(?<![${letter}\\d])(?:[XYZ]${SEP}|[xyz])(?:\\d${SEP}){6}\\d(?:${SEP}[A-Z]|[\\-]?[a-z])(?![${letter}\\d])`, "gu") },
  { kind: "NIF", pattern: new RegExp(`(?<![${letter}\\d])(?:ES|es)?(?:[ABCDEFGHJNPQRSUVW]${SEP}|[abcdefghjnpqrsuvw])(?:\\d${SEP}){6}\\d${SEP}[0-9A-J](?![${letter}\\d])`, "gu"),
    keep: notProtected },
  { kind: "DNI", pattern: new RegExp(`(?<![${letter}\\d])(?:\\d${SEP}){7}\\d(?:${SEP}[A-Z]|-?[a-z])(?![${letter}\\d])`, "gu"), keep: notProtected },
  { kind: "PHONE", pattern: new RegExp(`\\+\\d{1,3}(?:${SEP}\\(?\\d{1,4}\\)?){2,6}`, "gu"), keep: (value, at, text) => digitsOf(value) >= 8 && notProtected(value, at, text) },
  { kind: "PHONE", pattern: new RegExp(`(?<!\\d)00\\d{2}(?:${SEP}\\d{1,4}){2,7}(?!\\d)`, "gu"), keep: (value, at, text) => digitsOf(value) >= 10 && notProtected(value, at, text) },
  { kind: "PHONE", pattern: new RegExp(`(?<!\\d)[78]${SEP}\\(\\d{3,4}\\)${SEP}\\d{2,3}${SEP}\\d{2}${SEP}\\d{2}(?!\\d)`, "gu") },
  { kind: "PHONE", pattern: /(?:\(\d{3}\)\s?|(?<![\d.])\d{3}[\s.\-]{1,2})\d{3}[\s.\-]{1,2}\d{4}(?!\d|[.,]\d)/gu, keep: notProtected },
  { kind: "PHONE", pattern: new RegExp(`(?<![\\d.,/])[6789]\\d{2}(?:${SEP}\\d{2,3}){2,3}(?!\\d|[.,]\\d)`, "gu"), keep: (value, at, text) => digitsOf(value) === 9 && notProtected(value, at, text) },
  { kind: "АДРЕС", pattern: new RegExp(`(?:(?<![\\p{L}])[гГ]\\.\\s*[\\p{L}-]+,\\s*)?${streetWord}\\s*[\\p{L}\\p{M}'’.\\- ]{0,40}?,?\\s*(?:${ci("nº")}\\.?\\s*|${ci("д.")}\\s*|${ci("дом")}\\s*)?\\d{1,5}[\\p{L}]?(?![\\d])${addressTail}`, "gu") },
  { kind: "АДРЕС", pattern: new RegExp(`(?<![\\d])\\d{1,6}\\s+(?:\\p{Lu}[\\p{L}]+\\s+){1,3}${usStreet}(?:\\s+${ci("suite")}\\s+\\d+)?(?:,\\s*\\p{Lu}[\\p{L}]+(?:\\s\\p{Lu}[\\p{L}]+)?)?(?:,\\s*[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?`, "gu") },
  { kind: "АДРЕС", pattern: /(?<![\d.,])\d{5,6},?\s+(?!(?:Euros?|EUR|USD|Dollars?|Days?|Días?|Horas?|Hours?|Meses|Months?|Years?|Años)(?![\p{L}]))\p{Lu}[\p{Ll}]+(?:\s\p{Lu}[\p{Ll}]+)?(?:,\s*[\p{L}\s]{2,30}?,\s*(?:дом|д\.)\s*\d{1,5})?/gu },
  { kind: "АДРЕС", pattern: /(?<![A-Za-z])[A-Z]{2}\s\d{5}(?:-\d{4})?(?!\d)/gu, keep: value => !/^(?:EU|US|UK)/u.test(value) },
];

/** Runs of digit groups: a group glued to up to four letters before and two after; groups joined by a single space or
 * bracket when both sides hold two or more digits (a list of clauses «1.1 1.2» never joins). */
function numberSpans(text: string): Span[] {
  const token = new RegExp(`(?:(?<![${letter}])[${letter}]{1,4})?\\d(?:\\d|[.\\-/](?=\\d))*[${letter}]{0,2}(?![${letter}])|\\d(?:\\d|[.\\-/](?=\\d))*`, "gu");
  const tokens = [...text.matchAll(token)].map(found => ({ start: found.index, end: found.index + found[0].length, value: found[0] }));
  const spans: Span[] = [];
  let chain: typeof tokens = [];
  const lastGroup = (value: string) => /(\d+)\D*$/u.exec(value)?.[1] ?? "";
  const flush = () => {
    if (!chain.length) return;
    const start = chain[0].start;
    const end = chain.at(-1)!.end;
    const value = text.slice(start, end);
    if (/\d{7}/u.test(value.replace(/[\s.\-/()]/gu, "")) && !protectedNumber(value, start, text)) spans.push({ start, end, kind: "НОМЕР" });
    chain = [];
  };
  // The last group of digits of the chain as a reader would see it: a group split by a line break is one group.
  let carry = 0;
  const clauseNumber = (value: string) => /^\d{1,2}(?:\.\d{1,2})+\.?$/u.test(value);
  for (const item of tokens) {
    const previous = chain.at(-1);
    const gap = previous ? text.slice(previous.end, item.start) : "";
    const right = (/^\d+/u.exec(item.value)?.[0] ?? "").length;
    const plain = /^\d+$/u.test(item.value);
    const sentence = /\.\s/u.test(gap) && /^\d{1,3}(?:\.\d{1,3})*\.?\s\p{Lu}\p{L}/u.test(text.slice(item.start));
    const broken = !sentence && gap.includes("\n") && /^[\s().\-/]{1,3}$/u.test(gap) && !(clauseNumber(previous!.value) && clauseNumber(item.value));
    const spaced = !sentence && /^[\s().\-/]{1,3}$/u.test(gap) && /[\s()]/u.test(gap) && carry >= 2 && (right >= 2 || plain);
    if (previous && (broken || spaced)) {
      chain.push(item);
      carry = plain ? (broken ? carry + right : right) : lastGroup(item.value).length;
    } else {
      flush();
      chain = [item];
      carry = lastGroup(item.value).length;
    }
  }
  flush();
  return spans;
}

const overlaps = (spans: readonly Span[], start: number, end: number) => spans.some(span => start < span.end && end > span.start);

function collect(text: string): Span[] {
  const spans: Span[] = [];
  for (const rule of rules) {
    for (const found of text.matchAll(rule.pattern)) {
      const value = rule.group ? found[rule.group] : found[0];
      if (!value?.trim()) continue;
      const start = found.index + (rule.group ? found[0].lastIndexOf(value) : 0);
      const trimmed = (rule.trim ? rule.trim(value) : value).replace(/[\s.,]+$/u, "");
      const end = start + trimmed.length;
      if (overlaps(spans, start, end) || (rule.keep && !rule.keep(trimmed, start, text))) continue;
      spans.push({ start, end, kind: rule.kind });
    }
  }
  // The safety rule reads what the rules by kind left: their spans are blanked, so a run glued to them is still counted.
  let rest = text;
  for (const span of spans) rest = rest.slice(0, span.start) + "#".repeat(span.end - span.start) + rest.slice(span.end);
  for (const span of numberSpans(rest)) if (!overlaps(spans, span.start, span.end)) spans.push(span);
  return spans.sort((a, b) => a.start - b.start);
}

/** One value written two ways (spaces, dashes, line breaks, case) is the same value. */
const keyOf = (kind: MaskKind, value: string) => `${kind}:${kind === "ТЕКСТ" ? value : kind === "EMAIL" || kind === "АДРЕС"
  ? value.toLowerCase().replace(/\s+/gu, " ") : value.replace(/[\s.()\-/]/gu, "").toUpperCase()}`;

export function maskIdentifiers(source: string): { masked: string; labels: MaskLabels } {
  const labels: MaskLabels = {};
  const byValue = new Map<string, string>();
  const counts = new Map<MaskKind, number>();
  const labelFor = (kind: MaskKind, value: string) => {
    const key = keyOf(kind, value);
    const known = byValue.get(key);
    if (known) return known;
    const next = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, next);
    const label = `[${kind}-${next}]`;
    byValue.set(key, label);
    labels[label] = value;
    return label;
  };
  const normal = normalizeForMask(source);
  let masked = "";
  let at = 0;
  for (const span of collect(normal.text)) {
    const start = normal.origin[span.start];
    const end = normal.origin[span.end - 1] + 1;
    if (start < at) continue;
    const value = source.slice(start, end);
    masked += source.slice(at, start) + labelFor(span.kind, value);
    at = end;
  }
  return { masked: masked + source.slice(at), labels };
}

/** Every label of the masking (and of the escaping). */
const labelPattern = /\[(?:ТЕКСТ|EMAIL|IBAN|SWIFT|PASSPORT|INN|NIE|NIF|DNI|PHONE|АДРЕС|НОМЕР)-\d+\]/gu;

/** The server's way back for the owner, in one pass: every known label replaced with its value (an escaped label with
 * the literal string of the contract); an unknown label stays as written. */
export function unmask(text: string, labels: MaskLabels) {
  return text.replace(labelPattern, label => Object.hasOwn(labels, label) ? labels[label] : label);
}

/** The text is nothing but labels and punctuation: as a quote it says nothing. */
export const onlyLabels = (text: string) => text.replace(labelPattern, "").replace(/[\s\p{P}]/gu, "") === "";

/** Every string of a value unmasked (an assessment for the owner or for an export). */
export function unmaskDeep<T>(value: T, labels: MaskLabels): T {
  if (typeof value === "string") return unmask(value, labels) as T;
  if (Array.isArray(value)) return value.map(item => unmaskDeep(item, labels)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unmaskDeep(item, labels)])) as T;
  return value;
}
