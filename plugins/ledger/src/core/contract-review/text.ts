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

/** Spanish ordinal words of clauses and their numbers (accents and gender dropped). */
const ordinalNumbers: Record<string, number> = { PRIMER: 1, PRIMERA: 1, PRIMERO: 1, SEGUNDA: 2, SEGUNDO: 2, TERCERA: 3, TERCERO: 3, TERCER: 3, CUARTA: 4,
  CUARTO: 4, QUINTA: 5, QUINTO: 5, SEXTA: 6, SEXTO: 6, SEPTIMA: 7, SEPTIMO: 7, OCTAVA: 8, OCTAVO: 8, NOVENA: 9, NOVENO: 9, DECIMA: 10, DECIMO: 10,
  UNDECIMA: 11, UNDECIMO: 11, DUODECIMA: 12, DUODECIMO: 12, DECIMOTERCERA: 13, DECIMOCUARTA: 14, DECIMOQUINTA: 15, DECIMOSEXTA: 16,
  DECIMOSEPTIMA: 17, DECIMOCTAVA: 18, DECIMONOVENA: 19, VIGESIMA: 20, VIGESIMO: 20 };
const plainWord = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
const romanNumber = (value: string) => {
  const digits: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
  let total = 0;
  for (let index = 0; index < value.length; index++) {
    const current = digits[value[index]];
    const next = digits[value[index + 1]] ?? 0;
    total += current < next ? -current : current;
  }
  return total;
};
const headingWords = "(?:cl[aá]usula|clause|section|secci[oó]n|art[ií]culo|article|art\\.|статья|пункт|п\\.|раздел)";
const headingPrefix = new RegExp(`^\\s*${headingWords}\\s+`, "iu");
/** No `i` flag here: `\p{Lu}` must stay upper case (a wrapped line «60 days of receipt» is not a clause). */
const numberHeading = /^\s*(\d{1,3}(?:\.\d{1,3})*)\.?(?:\s+(?=[\p{Lu}"«“[(])|\s*[.:\-–—]|\s*$)/u;
const ordinalHeading = /^\s*(\p{L}+)\s*(?:[.:\-–—]|$)/u;
const romanHeading = /^\s*([IVXLC]{1,6})[.)]\s*(?:[-–—]\s*)?(?=\p{Lu})/u;
const letterHeading = /^\s*([a-zа-я])\)\s/u;
/** An annex without a clause number («ANEXO», «Anexo I. Equipos», «Приложение № 1», «Schedule 2»): its own part. */
const annexHeading = /^\s*(anexo|annex|appendix|schedule|exhibit|приложение)(?:\s+(?:n[º°.o]?\s*|№\s*)?([\dIVXLC]{1,4}))?(?=$|[\s.:\-–—])/iu;
/** The previous line ended a sentence (or there is none, or it is empty, or it is a heading): a number at the start of
 * this line may open a clause. An abbreviation before a reference («в п.», «art.», «núm.») does not end a sentence. */
const sentenceEnded = (previous: string | undefined) => previous === undefined || !previous.trim()
  || (/[.;:!?»"”)]\s*$/u.test(previous) && !abbreviationEnd.test(previous));
const abbreviationEnd = /(?:^|[\s(])(?:п|пп|подп|ст|ч|абз|art|arts|núm|n|no|nº|cl|sec|para)\.\s*$/iu;
/** The previous line goes on into this one (review of small slice 7, finding 3): it ends with a comma, a dash or an open
 * bracket, or with a preposition, an article or a conjunction («…within⏎2 Business Days», «…un plazo de⏎2 Días»). */
const continuation = /(?:[,(\-–—]|(?:^|[\s(])(?:within|in|of|on|at|to|for|by|with|from|into|than|per|under|after|before|the|a|an|and|or|nor|en|de|del|la|el|los|las|un|una|unos|unas|y|e|o|u|a|al|por|para|con|sin|desde|hasta|dentro|según|в|во|на|по|с|со|к|ко|о|об|от|до|за|из|и|или|течение))\s*$/iu;
const continues = (previous: string | undefined) => previous !== undefined && continuation.test(previous);

type Section = { id: string; line: number; title: string };
/** The clauses of a text by its numbering at the start of a line: «2.2 …», «Cláusula 3», «CLÁUSULA QUINTA. …», «QUINTA.-»,
 * «Статья 5», «Article 5», «Section 5», «IV. …», «b) …». Ordinals and roman numerals are read as numbers («QUINTA» = 5). */
export function clauseSections(text: string) {
  const lines = text.split("\n");
  const sections: Section[] = [];
  // A bare number without a dot («30 Días …») is a clause only when it goes on with the numbering; a letter («а)», «b)») is
  // a sub-item of the last numbered clause — its text belongs to that clause too.
  let lastTop = 0;
  let parent: string | null = null;
  lines.forEach((line, index) => {
    const prefixed = headingPrefix.test(line);
    const rest = line.replace(headingPrefix, "");
    // A short heading line («1. Предмет», «Статья 5. Ответственность») ends its «sentence» too.
    const previous = lines[index - 1];
    const ended = sentenceEnded(previous) || (sections.at(-1)?.line === index - 1 && previous.length <= 60 && !abbreviationEnd.test(previous)
      && !continues(previous));
    const number = numberHeading.exec(rest);
    if (number) {
      const bare = !number[1].includes(".") && !/^\s*\d{1,3}[.:\-–—]/u.test(rest);
      const top = Number(number[1].split(".")[0]);
      // A number at a line's start opens a clause after a finished sentence, or with a capital word after it; a wrapped
      // line («в п.⏎5.1. настоящего», «within⏎2 Business Days») does neither (review 4).
      const capital = /^\s*\d{1,3}(?:\.\d{1,3})*\.?\s+[\p{Lu}"«“[(]/u.test(rest);
      // A bare number with a capital word is a heading of its own line when it goes on with the numbering and the line is
      // short and ends no sentence («1 Objeto del contrato», «2 PRECIO»); a wrap («2 Business Days of … in writing.») is a
      // sentence (small slice 7, item 9).
      const bareHeading = bare && capital && line.trim().length <= 60 && !/[.;:!?,]\s*$/u.test(line) && !continues(previous);
      // A bare number not after a finished sentence opens a clause only on a line shaped as a heading — a few words
      // («1 Objeto del contrato», «2 PRECIO»); a longer one goes on the sentence above («…each request⏎2 Business Days
      // after it is made by the Client») — in doubt, no clause, so a quote is never «ok» under it (small slice 8, item 8).
      const words = rest.trim().split(/\s+/u).length - 1;
      const wrapped = bare && !prefixed && !sentenceEnded(previous) && words > 6;
      if (!wrapped && (prefixed || ended || (capital && !bare) || bareHeading) && (!bare || prefixed || top === lastTop + 1)) {
        if (!number[1].includes(".")) lastTop = top;
        parent = number[1];
        return sections.push({ id: number[1], line: index, title: line });
      }
    }
    const word = ordinalHeading.exec(rest);
    const ordinal = word && ordinalNumbers[plainWord(word[1])];
    if (ordinal && (prefixed || word![1] === word![1].toUpperCase())) {
      lastTop = ordinal;
      parent = String(ordinal);
      return sections.push({ id: parent, line: index, title: line });
    }
    const annex = ended && line.length <= 80 ? annexHeading.exec(line) : null;
    if (annex) {
      parent = `annex${annex[2] ? `-${annex[2].toUpperCase()}` : ""}`;
      return sections.push({ id: parent, line: index, title: line });
    }
    const roman = romanHeading.exec(rest);
    if (roman) {
      lastTop = romanNumber(roman[1]);
      parent = String(lastTop);
      return sections.push({ id: parent, line: index, title: line });
    }
    const letter = letterHeading.exec(line);
    if (letter) sections.push({ id: parent ? `${parent}.${letter[1]}` : letter[1], line: index, title: line });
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

/** The clause's own identifier: a number, an ordinal word or a roman numeral as a number, or a letter; `null` — words only. */
function clauseId(clause: string) {
  const rest = normalizeForQuote(clause).replace(headingPrefix, "");
  const number = /\d+(?:\.\d+)*/u.exec(rest)?.[0];
  if (number) return number;
  const words = plainWord(rest).match(/\p{L}+/gu) ?? [];
  const ordinal = words.map(word => ordinalNumbers[word]).find(Boolean);
  if (ordinal) return String(ordinal);
  const roman = rest.match(/(?<![\p{L}])[IVXLC]{1,6}(?![\p{L}])/u)?.[0];
  if (roman) return String(romanNumber(roman));
  return letterOf(clause);
}
/** A sub-item named by its letter only: «б)», «подпункт «б»», «letra b)». */
function letterOf(clause: string) {
  const rest = normalizeForQuote(clause).toLowerCase().replace(/^(?:подпункт|подп\.|letra|apartado|inciso|item)\s*/u, "");
  return /^["(]?([a-zа-я])["]?\)?$/u.exec(rest.trim())?.[1] ?? null;
}

export type ClauseCheck = "ok" | "unconfirmed" | "not_found" | "elsewhere";
/**
 * The clause and the quote together: the quote must lie in the text of the clause it names (or of its sub-clauses; a
 * clause known only by its sub-clauses — «5» with «5.1», «5.2» — is their union). Without a recognizable numbering (fewer
 * than two headings) the clause cannot be confirmed: «unconfirmed». A clause named by words («Governing Law») is the
 * clause whose heading line holds them.
 */
export function checkClause(text: string, clause: string, quote: string): ClauseCheck {
  const parsed = clauseSections(text);
  if (parsed.sections.length < 2) return "unconfirmed";
  const id = clauseId(clause);
  const letter = id && /^[a-zа-я]$/u.test(id) ? id : null;
  if (letter) {
    // A letter alone names a sub-item of some clause: one such sub-item — checked; several — the number is unconfirmed.
    const items = parsed.sections.filter(row => row.id === letter || row.id.endsWith(`.${letter}`));
    if (!items.length) return "not_found";
    const holding = items.filter(row => containsQuote(parsed.textOf(row), quote));
    return !holding.length ? "elsewhere" : items.length === 1 ? "ok" : "unconfirmed";
  }
  const words = normalizeForQuote(clause).replace(headingPrefix, "").toLowerCase();
  let candidates = id ? parsed.sections.filter(row => row.id === id)
    : words.length > 3 ? parsed.sections.filter(row => normalizeForQuote(row.title).toLowerCase().includes(words)) : [];
  if (!candidates.length && id) candidates = parsed.sections.filter(row => row.id.startsWith(`${id}.`));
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
