// Identifiers of a contract replaced with stable labels before the text reaches a model. The rule after review 3 (the
// coordinator's final narrowing): Ledger hides ONLY bank accounts IBAN and e-mail addresses. Everything else — names,
// addresses, phones, passports, tax and company numbers, cards, norms, sums, dates — reaches the model as written; the
// owner is told so in one phrase.
//   IBAN: a country of the ISO 13616 list, exactly that country's length, mod 97 = 1. Before the check the text is
//   canonical: NFKC (full-width letters and digits), case ignored, Cyrillic letters that look like Latin ones read as
//   Latin («ЕS91…»). Between groups any separator run joins: spaces of every kind, a tab, line breaks, one dot, comma,
//   hyphen, dash, underscore or slash — alone or between spaces (« - »). A line between two groups that is a page's
//   header or footer («2», «— 2 —», «ACME S.L. · Página 2 de 5», «стр. 2 из 5») is skipped when that gives a valid IBAN.
//   Letters before the country code («N.º», «№», «IBAN:», «ES-») stay outside the label.
//   E-mail: the usual format; a line break around «@» and inside the domain joins; «[at]» counts as «@».
// A label of the contract itself («[IBAN-1]» written in it) is escaped first ([ТЕКСТ-n] keeps the literal string), so it
// never turns into a real value when shown. One value — one label, numbered by kind in the order of appearance.

export type MaskKind = "ТЕКСТ" | "EMAIL" | "IBAN";
/** Label → the original value as written in the contract. */
export type MaskLabels = Record<string, string>;

/** What each label stands for, as the task explains it to the model. */
export const labelMeaning: Record<MaskKind, string> = {
  IBAN: "банковский счёт IBAN", EMAIL: "адрес электронной почты", "ТЕКСТ": "строка договора, которая сама выглядела как метка",
};

/** `lineStarts` — where each line starts in `text`; `edges` — the lines that are the first or last of a PDF page. */
type Canonical = { text: string; latin: string; origin: number[]; lineStarts: number[]; edges: Set<number> };
/** Cyrillic letters drawn as Latin ones (upper and lower case), read as the Latin capital for an IBAN. */
const lookAlikes: Record<string, string> = { А: "A", В: "B", С: "C", Е: "E", Н: "H", К: "K", М: "M", О: "O", Р: "P", Т: "T", Х: "X", У: "Y",
  Ѕ: "S", І: "I", Ј: "J", а: "A", в: "B", с: "C", е: "E", н: "H", к: "K", м: "M", о: "O", р: "P", т: "T", х: "X", у: "Y", ѕ: "S", і: "I", ј: "J" };
/** NFKC character by character (each canonical character knows the original one); `latin` — the same text with ASCII
 * letters in upper case and Cyrillic look-alikes as Latin, one character for one. */
function canonical(source: string, pageStarts: readonly number[]): Canonical {
  let text = "";
  let latin = "";
  const origin: number[] = [];
  for (let at = 0; at < source.length; at++) {
    for (const piece of source[at].normalize("NFKC")) {
      text += piece;
      latin += lookAlikes[piece] ?? (/[a-z]/u.test(piece) ? piece.toUpperCase() : piece);
      origin.push(at);
    }
  }
  const lineStarts = [0, ...[...text.matchAll(/\n/gu)].map(found => found.index + 1)];
  const edges = new Set(pageStarts.flatMap(line => [line - 1, line]));
  return { text, latin, origin, lineStarts, edges };
}

const mod97 = (value: string) => [...value].reduce((rest, char) => {
  const code = /[A-Z]/u.test(char) ? String(char.charCodeAt(0) - 55) : char;
  return [...code].reduce((acc, digit) => (acc * 10 + Number(digit)) % 97, rest);
}, 0);
/** ISO 13616 registry: country → IBAN length. */
const ibanLengths: Record<string, number> = { AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28, CH: 21,
  CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18, FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27,
  GT: 28, HN: 28, HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, LY: 25,
  MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28, NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22,
  RU: 33, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20, YE: 30 };

const separator = /[\s.,\-‐‑‒–—―−_/]/u;
const alnum = (char: string | undefined) => char !== undefined && /[A-Z0-9]/u.test(char);
/** A page's header or footer anywhere in the text: a short line ending with a page marker («Página 2 de 5»,
 * «ACME S.L. · Página 2 de 5», «Page 3 of 9», «стр. 2 из 5»). */
const pageMarker = (line: string) => line.length <= 120
  && /(?:^|[^\p{L}])(?:p[áa]gina|page|p[áa]g\.|seite|стр\.?|страница)\s*\d{1,4}(?:\s*(?:de|of|из|von|\/)\s*\d{1,4})?\s*$/iu.test(line);
/** A bare page number («2», «— 2 —», «2 de 5», «2/5»): a footer only as the first or last line of a PDF page. */
const pageNumber = (line: string) => /^\s*(?:\d{1,4}|[—–-]\s*\d{1,4}\s*[—–-]|\d{1,4}\s*(?:de|of|из|\/)\s*\d{1,4})\s*$/iu.test(line);

/** The line that starts at `at` (just after a line break) is a page's header or footer. */
function furnitureAt(view: Canonical, at: number): number | null {
  const end = view.text.indexOf("\n", at);
  if (end < 0) return null;
  const line = view.text.slice(at, end).replace(/\r$/u, "");
  if (!line.trim()) return null;
  if (pageMarker(line)) return end;
  return pageNumber(line) && view.edges.has(lineIndex(view, at)) ? end : null;
}
function lineIndex(view: Canonical, at: number) {
  let low = 0;
  let high = view.lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (view.lineStarts[middle] <= at) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Where the next group may start after the separator run at `pos`: one punctuation mark at most, twelve characters at
 * most; a page's header or footer line between groups skipped as another way. */
function afterSeparators(view: Canonical, pos: number): number[] {
  const { latin } = view;
  const found: number[] = [];
  const stack: [number, number, number][] = [[pos, 0, 0]];
  while (stack.length) {
    let [at, marks, count] = stack.pop()!;
    let broken = false;
    while (at < latin.length && separator.test(latin[at])) {
      if (latin[at] === "\n") {
        const end = furnitureAt(view, at + 1);
        if (end !== null) stack.push([end, marks, count]);
      }
      if (!/\s/u.test(latin[at])) marks++;
      count++;
      at++;
      if (marks > 1 || count > 12) { broken = true; break; }
    }
    if (!broken && at > pos && alnum(latin[at])) found.push(at);
  }
  return found;
}

/** Ways tried for one candidate: the branches exist only at a page's header or footer, this bound keeps any text linear. */
const maxSteps = 64;

/** The IBAN that starts at `start` (its country code): the index of its last character, or null. Written in groups, every
 * group but the last has at least two characters and there are no more groups than in a writing by four — a column of
 * quantities after «AT20» is no IBAN. */
function ibanAt(view: Canonical, start: number): number | null {
  const { latin } = view;
  const length = ibanLengths[latin.slice(start, start + 2)];
  if (!length || !/^\d\d$/u.test(latin.slice(start + 2, start + 4)) || /\d/u.test(latin[start - 1] ?? "")) return null;
  const maxGroups = Math.ceil(length / 4);
  let steps = 0;
  const walk = (from: number, read: string, end: number, group: number, groups: number): number | null => {
    if (++steps > maxSteps) return null;
    let pos = from;
    let value = read;
    let last = end;
    let size = group;
    while (value.length < length && alnum(latin[pos])) {
      value += latin[pos];
      last = pos;
      pos++;
      size++;
    }
    if (value.length === length) return !alnum(latin[last + 1]) && mod97(value.slice(4) + value.slice(0, 4)) === 1 ? last : null;
    if (size < 2 || groups + 2 > maxGroups) return null;
    for (const next of afterSeparators(view, pos)) {
      const found = walk(next, value, last, 0, groups + 1);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(start + 4, latin.slice(start, start + 4), start + 3, 4, 0);
}

/** Every label of the masking and of the escaping (only these are escaped in a contract:
 * «[RD-1619]» or «[ISO-9001]» stay as written) — with the kinds of older versions (labels are stored with a version,
 * an assessment made under the former rule still goes back). */
const labelPattern = /\[(?:ТЕКСТ|EMAIL|IBAN|CARD|DNI|NIE|NIF|INN|SNILS)-\d+\]/gu;

type Span = { start: number; end: number; kind: MaskKind; key: string };

const lineBreak = "(?:[ \\t]*\\r?\\n[ \\t]*)";
const domainLabel = "[\\p{L}\\p{N}-]+";
const domainPart = `${domainLabel}(?:${lineBreak}${domainLabel})*`;
/** An e-mail address: a line break around «@», after a dot or inside a domain label joins; never inside the top level. */
const emailPattern = new RegExp(`[A-Za-z0-9._%+-]+(?:${lineBreak}?@${lineBreak}?|[ \\t]?@[ \\t]?|[ \\t]*\\[at\\][ \\t]*)`
  + `${domainPart}(?:${lineBreak}?\\.${lineBreak}?${domainPart})*${lineBreak}?\\.${lineBreak}?(?:\\p{L}{2,}|xn--[a-z0-9-]{2,})(?![\\p{L}\\p{N}-])`, "giu");
/** An address whose top level follows a line break is taken only when what stands before the break is no address by
 * itself: «ana@ejemplo.es.⏎Fin» keeps «Fin» outside, «ana@ejemplo.⏎es» is one address. */
function emailText(found: string) {
  const dot = found.lastIndexOf(".");
  const shorter = found.slice(0, dot);
  return /\n/u.test(found.slice(dot)) && new RegExp(`^(?:${emailPattern.source})$`, "iu").test(shorter) ? shorter : found;
}

function collect(view: Canonical): Span[] {
  const spans: Span[] = [];
  const free = (start: number, end: number) => !spans.some(other => start < other.end && end > other.start);
  for (const found of view.text.matchAll(labelPattern)) {
    spans.push({ start: found.index, end: found.index + found[0].length, kind: "ТЕКСТ", key: `ТЕКСТ:${found[0]}` });
  }
  for (const found of view.text.matchAll(emailPattern)) {
    const address = emailText(found[0]);
    const end = found.index + address.length;
    if (free(found.index, end)) spans.push({ start: found.index, end, kind: "EMAIL",
      key: `EMAIL:${address.toUpperCase().replace(/\s|\[AT\]/gu, match => /\S/u.test(match) ? "@" : "")}` });
  }
  for (let start = 0; start < view.latin.length - 4; start++) {
    if (!/[A-Z]/u.test(view.latin[start]) || !free(start, start + 1)) continue;
    const last = ibanAt(view, start);
    if (last === null || !free(start, last + 1)) continue;
    const value = [...view.latin.slice(start, last + 1)].filter(alnum).join("");
    spans.push({ start, end: last + 1, kind: "IBAN", key: `IBAN:${value}` });
    start = last;
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** `hide: false` — the owner's default: nothing is searched, the text goes as written, no label table (a label the model
 * writes is shown as it is). `pageStarts` — the lines (of `source`) that start a PDF page: a bare page number is skipped
 * between the groups of an IBAN only next to such a boundary. */
export function maskIdentifiers(source: string, options: { hide?: boolean; pageStarts?: readonly number[] } = {}): { masked: string; labels: MaskLabels } {
  if (options.hide === false) return { masked: source, labels: {} };
  const labels: MaskLabels = {};
  const byValue = new Map<string, string>();
  const counts = new Map<MaskKind, number>();
  const labelFor = (kind: MaskKind, key: string, value: string) => {
    const known = byValue.get(key);
    if (known) return known;
    const next = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, next);
    const label = `[${kind}-${next}]`;
    byValue.set(key, label);
    labels[label] = value;
    return label;
  };
  const view = canonical(source, options.pageStarts ?? []);
  const spans = collect(view);
  let masked = "";
  let at = 0;
  for (const span of spans) {
    const start = view.origin[span.start];
    const end = view.origin[span.end - 1] + 1;
    if (start < at) continue;
    masked += source.slice(at, start) + labelFor(span.kind, span.key, source.slice(start, end));
    at = end;
  }
  return { masked: masked + source.slice(at), labels };
}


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
