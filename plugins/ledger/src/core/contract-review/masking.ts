// Identifiers of a contract replaced with stable labels before the text reaches a model. The rule after review 2 (the
// coordinator's decision): Ledger hides ONLY what it recognizes exactly — by format AND checksum:
//   IBAN (mod 97, any country), card numbers (Luhn, 13–19 digits), DNI / NIE (the mod-23 letter), CIF (its control
//   character), ИНН 10 and 12 digits (control digits), СНИЛС (control number) — and e-mail addresses (one unambiguous
//   format). A candidate whose checksum does not hold is NOT masked. Everything else (names, addresses, phones,
//   passports, norms, sums, dates) reaches the model as written; the owner is told so.
// Before the search the text is canonical: NFKC (full-width digits and letters), and inside a candidate any separator
// between groups — spaces of every kind, a line break, a tab, a dot, a comma, a hyphen, every dash, an underscore, a slash —
// is ignored; a line that is only a page number («Página 1 de 2», «— 1 —») counts as a separator too; case is ignored.
// A label of the contract itself («[NIF-1]» written in it) is escaped first ([ТЕКСТ-n] keeps the literal string), so it
// never turns into a real value when shown. One value — one label, numbered by kind in the order of appearance.

export type MaskKind = "ТЕКСТ" | "EMAIL" | "IBAN" | "CARD" | "DNI" | "NIE" | "NIF" | "INN" | "SNILS";
/** Label → the original value as written in the contract. */
export type MaskLabels = Record<string, string>;

/** What each label stands for, as the task explains it to the model. */
export const labelMeaning: Record<Exclude<MaskKind, "ТЕКСТ">, string> & { "ТЕКСТ": string } = {
  IBAN: "IBAN", CARD: "номер банковской карты", DNI: "DNI (Испания)", NIE: "NIE (Испания)", NIF: "NIF/CIF организации (Испания)",
  INN: "ИНН", SNILS: "СНИЛС", EMAIL: "адрес электронной почты", "ТЕКСТ": "строка договора, которая сама выглядела как метка",
};

const separatorChars = /[\s    .,\-‐‑‒–—―−_/]/u;
/** A line that is nothing but a page's number (a PDF header or footer between two halves of a number). */
const pageLine = /^[ \t ]*(?:(?:p[áa]gina|page|p[áa]g\.|стр\.?|страница)\s*\d{1,4}(?:\s*(?:de|of|из|\/)\s*\d{1,4})?|[—–-]\s*\d{1,4}\s*[—–-]|\d{1,3}\s*(?:de|of|из)\s*\d{1,3})[ \t ]*$/iu;

type Canonical = { text: string; origin: number[] };
/** NFKC character by character (each canonical character knows the original one); page-number lines become spaces. */
function canonical(source: string): Canonical {
  let text = "";
  const origin: number[] = [];
  let lineStart = 0;
  const lines = source.split("\n");
  for (const [index, line] of lines.entries()) {
    const furniture = pageLine.test(line.replace(/\r$/u, "").normalize("NFKC"));
    for (let at = 0; at < line.length; at++) {
      const char = furniture ? " " : line[at].normalize("NFKC");
      for (const piece of char) {
        text += piece;
        origin.push(lineStart + at);
      }
    }
    if (index < lines.length - 1) {
      text += "\n";
      origin.push(lineStart + line.length);
    }
    lineStart += line.length + 1;
  }
  return { text, origin };
}

const mod97 = (value: string) => [...value].reduce((rest, char) => {
  const code = /[A-Z]/u.test(char) ? String(char.charCodeAt(0) - 55) : char;
  return [...code].reduce((acc, digit) => (acc * 10 + Number(digit)) % 97, rest);
}, 0);
const ibanLengths: Record<string, number> = { AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, CH: 21, CR: 22, CY: 28,
  CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HR: 21, HU: 28, IE: 22, IL: 23,
  IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19, MR: 27, MT: 31, MU: 30, NL: 18, NO: 15,
  PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SE: 24, SI: 19, SK: 24, SM: 27, TN: 24, TR: 26, UA: 29, VG: 24, XK: 20 };
function isIban(value: string) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u.test(value)) return false;
  const length = ibanLengths[value.slice(0, 2)];
  if (length !== undefined && value.length !== length) return false;
  return mod97(value.slice(4) + value.slice(0, 4)) === 1;
}
function luhn(value: string) {
  const sum = [...value].reverse().reduce((total, char, index) => {
    const doubled = Number(char) * (index % 2 ? 2 : 1);
    return total + (doubled > 9 ? doubled - 9 : doubled);
  }, 0);
  return sum % 10 === 0;
}
const isCard = (value: string) => /^[2-6]\d{12,18}$/u.test(value) && luhn(value);
const dniLetters = "TRWAGMYFPDXBNJZSQVHLCKE";
const isDni = (value: string) => /^(?:ES)?\d{8}[A-Z]$/u.test(value) && dniLetters[Number(value.slice(-9, -1)) % 23] === value.at(-1);
const isNie = (value: string) => /^(?:ES)?[XYZ]\d{7}[A-Z]$/u.test(value)
  && dniLetters[Number(`${"XYZ".indexOf(value.at(-9)!)}${value.slice(-8, -1)}`) % 23] === value.at(-1);
function isCif(value: string) {
  const match = /^(?:ES)?([ABCDEFGHJNPQRSUVW])(\d{7})([0-9A-J])$/u.exec(value);
  if (!match) return false;
  const [, head, body, given] = match;
  const sum = [...body].reduce((total, char, index) => {
    if (index % 2) return total + Number(char);
    const doubled = Number(char) * 2;
    return total + Math.floor(doubled / 10) + doubled % 10;
  }, 0);
  const check = (10 - sum % 10) % 10;
  const letter = "JABCDEFGHI"[check];
  if ("PQRSNW".includes(head)) return given === letter;
  if ("ABEH".includes(head)) return given === String(check);
  return given === String(check) || given === letter;
}
const innDigit = (value: string, weights: readonly number[]) => weights.reduce((total, weight, index) => total + weight * Number(value[index]), 0) % 11 % 10;
function isInn(value: string) {
  if (/^\d{10}$/u.test(value)) return innDigit(value, [2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(value[9]);
  if (/^\d{12}$/u.test(value)) return innDigit(value, [7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(value[10])
    && innDigit(value, [3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(value[11]);
  return false;
}
function isSnils(value: string) {
  if (!/^\d{11}$/u.test(value) || Number(value.slice(0, 9)) <= 1001998) return false;
  const sum = [...value.slice(0, 9)].reduce((total, char, index) => total + Number(char) * (9 - index), 0);
  const check = sum < 100 ? sum : sum % 101 === 100 ? 0 : sum % 101;
  return check === Number(value.slice(9));
}

/** Kinds by checksum, longest first where a value could be a part of another. */
const kinds: readonly { kind: MaskKind; test(value: string): boolean; digitsOnly: boolean }[] = [
  { kind: "IBAN", test: isIban, digitsOnly: false },
  { kind: "NIE", test: isNie, digitsOnly: false },
  { kind: "DNI", test: isDni, digitsOnly: false },
  { kind: "NIF", test: isCif, digitsOnly: false },
  { kind: "CARD", test: isCard, digitsOnly: true },
  { kind: "INN", test: isInn, digitsOnly: true },
  { kind: "SNILS", test: isSnils, digitsOnly: true },
];

/** A separator run inside a written number: whitespace (a line break included), or one punctuation mark — alone or at a
 * line's end — never punctuation between spaces (« — » ends a phrase, «, » lists). */
const joins = (run: string) => /^\s+$/u.test(run) || /^[.,\-‐‑‒–—―−_/](?:[ \t ]*\r?\n\s*)?$/u.test(run) || /^\s*\r?\n\s*[.,\-‐‑‒–—―−_/]$/u.test(run);
/** A day, a month, a year: «18.06.2026», «06/18/2026», «2026-06-18» — same separator twice, a real day and month. */
const day = "(?:0?[1-9]|[12]\\d|3[01])";
const month = "(?:0?[1-9]|1[0-2])";
const dateText = `(?:${day}([./-])${month}\\1(?:\\d{4}|\\d{2})|${month}([./-])${day}\\2\\d{4}|\\d{4}([./-])${month}\\3${day})`;
/**
 * A sum written in groups is not a number to hide, even when its digits would pass a checksum: groups of three after a
 * first group of one to three digits, ONE thousands separator used throughout (a space of any kind, a dot, a comma, an
 * apostrophe — never a line break), an optional decimal part of one or two digits after the other separator
 * («12 000 000,00», «1.234.567,89», «620 238 849.69»). This is the rule's boundary: such a string reads as a sum.
 */
export function looksLikeSum(raw: string) {
  const match = /^\d{1,3}((?:[ \u00a0\u202f\u2009.,'’])\d{3})+(?:([.,])\d{1,2})?$/u.exec(raw);
  if (!match) return false;
  const thousands = [...raw.matchAll(/\D/gu)].map(found => found[0]);
  const decimal = match[2] && /[.,]\d{1,2}$/u.test(raw) ? thousands.pop() : undefined;
  return thousands.length > 0 && thousands.every(char => char === thousands[0]) && decimal !== thousands[0];
}
const sumOrDate = (raw: string) => looksLikeSum(raw) || new RegExp(`^${dateText}(?:\\s*[-–—/]\\s*${dateText.replace(/\\([123])/gu, (_, n) => `\\${Number(n) + 3}`)})?$`, "u").test(raw);
const moneyNear = (before: string, after: string) => /(?:€|\$|£|₽|(?<![\p{L}])(?:eur|usd|rub|gbp|chf))\s?$/iu.test(before)
  || /^\s?(?:,\d{1,2})?\s?(?:de\s+)?(?:€|\$|£|₽|(?:eur|euros?|usd|rub|gbp|chf|d[oó]lares|dollars?)(?![\p{L}])|руб|рубл|евро)/iu.test(after);

type Span = { start: number; end: number; kind: MaskKind };

/** Dates are never a part of a number to hide: a period «18.06.2026-18.06.2027» would otherwise lend digits to one. */
const datePattern = new RegExp(`(?<![\\d.])${dateText}(?![\\d])`, "gu");

function numberSpans(text: string, taken: readonly Span[]): Span[] {
  const dates = [...text.matchAll(datePattern)].map(found => ({ start: found.index, end: found.index + found[0].length }));
  const atoms = [...text.matchAll(/[A-Za-z0-9]+/gu)].map(found => ({ start: found.index, end: found.index + found[0].length, value: found[0].toUpperCase() }))
    .filter(atom => ![...taken, ...dates].some(span => atom.start < span.end && atom.end > span.start));
  const spans: Span[] = [];
  for (let first = 0; first < atoms.length; first++) {
    let compact = "";
    let best: { last: number; kind: MaskKind; strip: number } | null = null;
    // The first atom may start with a word glued to the number («DNI12345678Z», «Ref:ES91…» has a colon already).
    const lead = /^[A-Z]{1,4}(?=\d)/u.exec(atoms[first].value)?.[0].length ?? 0;
    for (const strip of lead ? [0, lead] : [0]) {
      compact = "";
      // Groups of one digit away from a line break: one is a short tail («4521 9975 4001 9»), more is a list («1.1 1.2»).
      const runs: string[] = [];
      for (let last = first; last < atoms.length; last++) {
        const atom = atoms[last];
        if (last > first) {
          const run = text.slice(atoms[last - 1].end, atom.start);
          if (run.length > 40 || !run.length || ![...run].every(char => separatorChars.test(char)) || !joins(run)) break;
          runs.push(run);
        }
        const singles = atoms.slice(first, last + 1).filter((item, index) => item.value.length === 1
          && !(runs[index - 1] ?? "").includes("\n") && !(runs[index] ?? "").includes("\n")).length;
        compact += last === first ? atom.value.slice(strip) : atom.value;
        if (compact.length > 34) break;
        const raw = text.slice(atoms[first].start + strip, atom.end);
        for (const kind of kinds) {
          if (!kind.test(compact)) continue;
          if (kind.digitsOnly && (singles > 1 || sumOrDate(raw)
            || moneyNear(text.slice(Math.max(0, atoms[first].start - 8), atoms[first].start), text.slice(atom.end, atom.end + 16)))) continue;
          if (!best || last > best.last) best = { last, kind: kind.kind, strip };
          break;
        }
      }
      if (best) break;
    }
    if (best) {
      spans.push({ start: atoms[first].start + best.strip, end: atoms[best.last].end, kind: best.kind });
      first = best.last;
    }
  }
  return spans;
}

function collect(text: string): Span[] {
  const spans: Span[] = [];
  for (const found of text.matchAll(/\[[A-ZА-ЯЁ]{2,12}-\d{1,4}\]/gu)) spans.push({ start: found.index, end: found.index + found[0].length, kind: "ТЕКСТ" });
  for (const found of text.matchAll(/[A-Za-z0-9._%+-]+ ?@ ?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu)) {
    const span = { start: found.index, end: found.index + found[0].length, kind: "EMAIL" as const };
    if (!spans.some(other => span.start < other.end && span.end > other.start)) spans.push(span);
  }
  spans.push(...numberSpans(text, spans));
  return spans.sort((a, b) => a.start - b.start);
}

/** One value written two ways (separators, case, full width) is the same value. */
const keyOf = (kind: MaskKind, value: string) => `${kind}:${kind === "ТЕКСТ" ? value : value.normalize("NFKC").toUpperCase().replace(/[^0-9A-Z@.]/gu, "")}`;

/** `hide: false` — the owner turned the hiding off: the text goes as written (labels of the contract's own label-like
 * strings are still escaped, so nothing ever turns into another value). */
export function maskIdentifiers(source: string, options: { hide?: boolean } = {}): { masked: string; labels: MaskLabels } {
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
  const view = canonical(source);
  const spans = collect(view.text).filter(span => options.hide !== false || span.kind === "ТЕКСТ");
  let masked = "";
  let at = 0;
  for (const span of spans) {
    const start = view.origin[span.start];
    const end = view.origin[span.end - 1] + 1;
    if (start < at) continue;
    masked += source.slice(at, start) + labelFor(span.kind, source.slice(start, end));
    at = end;
  }
  return { masked: masked + source.slice(at), labels };
}

/** Every label of the masking (and of the escaping). */
const labelPattern = /\[(?:ТЕКСТ|EMAIL|IBAN|CARD|DNI|NIE|NIF|INN|SNILS)-\d+\]/gu;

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
