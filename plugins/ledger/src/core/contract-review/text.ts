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

/**
 * The clause is in the text: its number (`5.2`, `12`, `IV`) as a number of its own — not a part of `15.2` or `5.21` —
 * or, without a number, its words («TERCERA», «Governing Law») case-insensitively.
 */
export function clauseFound(text: string, clause: string) {
  const plain = normalizeForQuote(text);
  const number = /\d+(?:\.\d+)*/u.exec(clause)?.[0];
  if (number) return new RegExp(`(?<![\\d.])${escape(number)}(?!\\.?\\d)`, "u").test(plain);
  const roman = /\b[IVXLC]{1,6}\b/u.exec(clause)?.[0];
  if (roman) return new RegExp(`(?<![\\p{L}])${roman}(?![\\p{L}])`, "u").test(plain);
  const words = normalizeForQuote(clause).replace(/^(?:п\.|пункт|cl[aá]usula|clause|section|art\.?|artículo|article)\s*/iu, "");
  return words.length > 1 && plain.toLowerCase().includes(words.toLowerCase());
}
