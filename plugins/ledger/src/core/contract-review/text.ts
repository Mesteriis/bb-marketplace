// The contract's text as the review reads it: lines from a PDF or a DOCX joined, «no text» and «too long» said honestly,
// and the normalization under which a model's «verbatim quote» must be found in the text it was given.

/** A scan without recognition yields a few stray characters at most; a contract has far more. */
export const contractTextLimits = { minLetters: 200, maxChars: 120_000 } as const;

export type ContractText = { kind: "text"; text: string; chars: number } | { kind: "no_text" } | { kind: "too_long"; chars: number; max: number };

/** Lines of the file → the text the review works on, or why there is none. */
export function readContractText(lines: readonly string[]): ContractText {
  const text = lines.map(line => line.replace(/[ \t]+$/gu, "")).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  if (text.replace(/\s/gu, "").length < contractTextLimits.minLetters) return { kind: "no_text" };
  if (text.length > contractTextLimits.maxChars) return { kind: "too_long", chars: text.length, max: contractTextLimits.maxChars };
  return { kind: "text", text, chars: text.length };
}

/** Spaces and line breaks collapsed, a word hyphenated at a line end joined, soft hyphens dropped, quotes, apostrophes and
 * dashes of every typography brought to one form. Letters and their case stay: a quote is verbatim. */
export function normalizeForQuote(text: string) {
  return text.replace(/­/gu, "")
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, "$1$2")
    .replace(/[    ]/gu, " ")
    .replace(/[«»“”„‟"]/gu, "\"")
    .replace(/[‘’‚‛`´']/gu, "'")
    .replace(/[‐‑‒–—―]/gu, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The quote is a part of the text under the normalization above; an empty quote is never found. */
export function containsQuote(text: string, quote: string) {
  const needle = normalizeForQuote(quote);
  return needle.length > 0 && normalizeForQuote(text).includes(needle);
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** A quote that says something: 20+ characters and 4+ words after normalization, not only labels and punctuation. */
export const quoteLimits = { minChars: 20, minWords: 4 } as const;
export function quoteLongEnough(quote: string) {
  const plain = normalizeForQuote(quote);
  const words = plain.replace(/\[[A-ZА-ЯЁ]{2,12}-\d+\]/gu, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  return plain.length >= quoteLimits.minChars && words.length >= quoteLimits.minWords;
}

const ordinals = ["PRIMERA", "PRIMERO", "SEGUNDA", "SEGUNDO", "TERCERA", "TERCERO", "CUARTA", "CUARTO", "QUINTA", "QUINTO", "SEXTA", "SEXTO",
  "SEPTIMA", "SEPTIMO", "OCTAVA", "OCTAVO", "NOVENA", "NOVENO", "DECIMA", "DECIMO", "UNDECIMA", "DUODECIMA", "VIGESIMA"];
const plainWord = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
const headingWords = "(?:cl[aá]usula|clause|section|secci[oó]n|art[ií]culo|article|art\\.|статья|пункт|п\\.)";
const headingPrefix = new RegExp(`^\\s*${headingWords}\\s+`, "iu");
/** No `i` flag here: `\p{Lu}` must stay upper case (a wrapped line «60 days of receipt» is not a clause). */
const numberHeading = /^\s*(\d{1,3}(?:\.\d{1,3})*)\.?(?:\s+(?=[\p{Lu}"«“[(])|\s*$)/u;
const wordHeading = /^\s*(\p{L}+(?:\s\p{L}+)?)\s*[.:\-–—]/u;
const romanHeading = /^\s*([IVXLC]{1,6})[.)]\s/u;

type Section = { id: string; line: number; title: string };
/** The clauses of a text by its numbering: «2.2 …», «Cláusula 3», «TERCERA. …», «IV. …» at the start of a line. A line
 * that starts with a number but goes on in lower case («60 days of receipt») is a wrapped line, not a clause. */
export function clauseSections(text: string) {
  const lines = text.split("\n");
  const sections: Section[] = [];
  lines.forEach((line, index) => {
    const number = numberHeading.exec(line.replace(headingPrefix, ""));
    if (number) return sections.push({ id: number[1], line: index, title: line });
    const word = wordHeading.exec(line);
    const ordinal = word && plainWord(word[1]).split(" ")[0];
    if (ordinal && ordinals.includes(ordinal) && word![1] === word![1].toUpperCase()) return sections.push({ id: ordinal, line: index, title: line });
    const roman = romanHeading.exec(line);
    if (roman) sections.push({ id: roman[1], line: index, title: line });
  });
  const within = (id: string, other: string) => other === id || other.startsWith(`${id}.`);
  return {
    lines, sections,
    /** The text of a clause with its sub-clauses: up to the next heading that is not one of them. */
    textOf(section: Section) {
      const next = sections.find(row => row.line > section.line && !within(section.id, row.id));
      return lines.slice(section.line, next ? next.line : lines.length).join("\n");
    },
  };
}

/** The clause's own identifier: its number, its ordinal word or its roman numeral; `null` — words only. */
function clauseId(clause: string) {
  const number = /\d+(?:\.\d+)*/u.exec(clause)?.[0];
  if (number) return number;
  const words = plainWord(clause).match(/\p{L}+/gu) ?? [];
  const ordinal = words.find(word => ordinals.includes(word));
  if (ordinal) return ordinal;
  return words.find(word => /^[IVXLC]{1,6}$/u.test(word)) ?? null;
}

export type ClauseCheck = "ok" | "unconfirmed" | "not_found" | "elsewhere";
/**
 * The clause and the quote together: the quote must lie in the text of the clause it names (or of its sub-clauses).
 * Without a recognizable numbering (fewer than two headings) the clause cannot be confirmed: «unconfirmed». A clause
 * named by words («Governing Law») is the clause whose heading line holds them.
 */
export function checkClause(text: string, clause: string, quote: string): ClauseCheck {
  const parsed = clauseSections(text);
  if (parsed.sections.length < 2) return "unconfirmed";
  const id = clauseId(clause);
  const words = normalizeForQuote(clause).replace(new RegExp(`^${headingWords}\\s*`, "iu"), "").toLowerCase();
  const candidates = id ? parsed.sections.filter(row => row.id === id)
    : words.length > 3 ? parsed.sections.filter(row => normalizeForQuote(row.title).toLowerCase().includes(words)) : [];
  if (!candidates.length) return "not_found";
  return candidates.some(row => containsQuote(parsed.textOf(row), quote)) ? "ok" : "elsewhere";
}

/** Kept for callers that only ask whether a clause exists at all (any heading with its number or words). */
export function clauseFound(text: string, clause: string) {
  const plain = normalizeForQuote(text);
  const number = /\d+(?:\.\d+)*/u.exec(clause)?.[0];
  if (number) return new RegExp(`(?<![\\d.])${escape(number)}(?!\\.?\\d)`, "u").test(plain);
  const roman = /\b[IVXLC]{1,6}\b/u.exec(clause)?.[0];
  if (roman) return new RegExp(`(?<![\\p{L}])${roman}(?![\\p{L}])`, "u").test(plain);
  const words = normalizeForQuote(clause).replace(/^(?:п\.|пункт|cl[aá]usula|clause|section|art\.?|artículo|article)\s*/iu, "");
  return words.length > 1 && plain.toLowerCase().includes(words.toLowerCase());
}
