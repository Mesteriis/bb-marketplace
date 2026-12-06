// Identifiers of a contract replaced with stable labels before any text reaches a model: tax ids (NIF/CIF, NIE, DNI,
// ИНН), passports, IBAN and account numbers, phones, e-mail, exact addresses. One value — one label (`[NIE-1]`), numbered
// by kind in the order of appearance, so the model's quotes stay quotes of the masked text and the server puts the
// values back for the owner. The labels table never leaves Ledger.

export type MaskKind = "EMAIL" | "IBAN" | "PASSPORT" | "INN" | "ACCOUNT" | "NIE" | "NIF" | "DNI" | "PHONE" | "ADDRESS";
/** Label → the original value as written in the contract. */
export type MaskLabels = Record<string, string>;

type Rule = { kind: MaskKind; pattern: RegExp; /** The capture group holding the value; 0 — the whole match. */ group: number };

const street = "(?:Calle|C\\/|Avda\\.?|Avenida|Plaza|Pza\\.?|Paseo|Carrer|Passeig|Passatge|Rambla|Camino|Ronda|Travesía|ул\\.|улица|пр-т|проспект|пер\\.|переулок)";
const usStreet = "(?:Street|St\\.|Avenue|Ave\\.|Road|Rd\\.|Boulevard|Blvd\\.|Lane|Ln\\.|Drive|Dr\\.|Way|Court|Ct\\.)";
const notCity = "(?:Euros?|EUR|USD|Dollars?|Days?|Días?|Horas?|Hours?|Meses|Months?)";

/** In order: what a later rule would also catch goes first (an e-mail before a phone, an IBAN before account digits). */
const rules: readonly Rule[] = [
  { kind: "EMAIL", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, group: 0 },
  { kind: "IBAN", pattern: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b/gu, group: 0 },
  { kind: "PASSPORT", pattern: /(?:passport|pasaporte|паспорт[а-я]*)(?:\s+(?:no\.?|n[º°o]\.?|number|número|серия и номер|номер|№))?\s*[:#№]?\s*([A-ZА-Я0-9]{2}[A-ZА-Я0-9 ]{3,12}[A-ZА-Я0-9])/giu, group: 1 },
  { kind: "INN", pattern: /(?:ИНН|INN)\s*:?\s*(\d{12}|\d{10})\b/gu, group: 1 },
  { kind: "ACCOUNT", pattern: /(?:account(?:\s+(?:no\.?|number))?|cuenta|сч[её]т[а-я]*|р\/с|к\/с)\s*[:#№]?\s*(\d[\d -]{8,32}\d)/giu, group: 1 },
  { kind: "ACCOUNT", pattern: /\b\d{16,34}\b/gu, group: 0 },
  { kind: "NIE", pattern: /\b[XYZ]-?\s?\d{7}-?\s?[A-Z]\b/gu, group: 0 },
  { kind: "NIF", pattern: /\b[ABCDEFGHJNPQRSUVW]-?\s?\d{7}-?\s?[0-9A-J]\b/gu, group: 0 },
  { kind: "DNI", pattern: /\b\d{8}-?\s?[A-Z]\b/gu, group: 0 },
  { kind: "PHONE", pattern: /\+\d{1,3}(?:[\s.-]?\(?\d{1,4}\)?){2,5}\d/gu, group: 0 },
  { kind: "PHONE", pattern: /\(\d{3}\)\s?\d{3}-\d{4}\b/gu, group: 0 },
  { kind: "PHONE", pattern: /\b[6789]\d{2}[\s.-]?\d{3}[\s.-]?\d{3}\b/gu, group: 0 },
  { kind: "ADDRESS", pattern: new RegExp(`${street}\\s+[^\\n,;]{2,60}?,?\\s*(?:n[º°o]\\.?\\s*)?\\d{1,5}[A-Za-z]?\\b`, "gu"), group: 0 },
  { kind: "ADDRESS", pattern: new RegExp(`\\b\\d{1,6}\\s+(?:[A-Z][A-Za-z]+\\s+){1,4}${usStreet}`, "gu"), group: 0 },
  { kind: "ADDRESS", pattern: new RegExp(`\\b\\d{5}\\s+(?!${notCity}\\b)[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+(?:\\s[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)?`, "gu"), group: 0 },
];

/** A label already in the text is not touched by later rules. */
const labelPattern = /\[(?:EMAIL|IBAN|PASSPORT|INN|ACCOUNT|NIE|NIF|DNI|PHONE|ADDRESS)-\d+\]/gu;
/** One value written two ways (with spaces, dashes, lower case) is the same value. */
const keyOf = (kind: MaskKind, value: string) => `${kind}:${kind === "EMAIL" || kind === "ADDRESS" ? value.toLowerCase().replace(/\s+/gu, " ")
  : value.replace(/[\s.()-]/gu, "").toUpperCase()}`;

export function maskIdentifiers(text: string): { masked: string; labels: MaskLabels } {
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
  let masked = text;
  for (const rule of rules) {
    // Pieces already masked stay as they are: split around labels and mask the rest.
    masked = splitAround(masked, labelPattern).map(piece => piece.label ? piece.text : piece.text.replace(rule.pattern, (match, ...groups) => {
      const value = rule.group ? String(groups[rule.group - 1] ?? "") : match;
      if (!value.trim()) return match;
      const at = match.lastIndexOf(value);
      return `${match.slice(0, at)}${labelFor(rule.kind, value)}${match.slice(at + value.length)}`;
    })).join("");
  }
  return { masked, labels };
}

function splitAround(text: string, pattern: RegExp) {
  const pieces: { text: string; label: boolean }[] = [];
  let last = 0;
  for (const found of text.matchAll(pattern)) {
    if (found.index > last) pieces.push({ text: text.slice(last, found.index), label: false });
    pieces.push({ text: found[0], label: true });
    last = found.index + found[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), label: false });
  return pieces;
}

/** The server's way back for the owner: every known label replaced with its value; an unknown label stays as written. */
export function unmask(text: string, labels: MaskLabels) {
  return text.replace(labelPattern, label => Object.hasOwn(labels, label) ? labels[label] : label);
}

/** Every string of a value unmasked (an assessment for the owner or for an export). */
export function unmaskDeep<T>(value: T, labels: MaskLabels): T {
  if (typeof value === "string") return unmask(value, labels) as T;
  if (Array.isArray(value)) return value.map(item => unmaskDeep(item, labels)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, unmaskDeep(item, labels)])) as T;
  return value;
}
