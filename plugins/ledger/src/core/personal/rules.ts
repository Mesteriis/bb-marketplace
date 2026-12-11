// Auto-labelling rules: an ordered list, the first rule whose condition holds labels the operation.
import { z } from "zod";
import { categoryId, signAllows, type Category } from "./categories.ts";
import { settableSphere } from "./label.ts";

export class RuleError extends Error {}

const minor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
export const ruleBody = z.strictObject({
  /**
   * `contains`: the description holds the text. `pattern`: alternatives split by `|`, in each `*` stands for any
   * characters; an alternative matches anywhere in the description. Both ignore case; no other character is special.
   */
  match: z.strictObject({ kind: z.enum(["contains", "pattern"]), text: z.string().min(1).max(200) }),
  account: z.string().min(1).max(256).optional(),
  sign: z.enum(["debit", "credit"]).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/u).optional(),
  /** Bounds of the absolute amount in minor units, both inclusive. */
  minMinor: minor.optional(),
  maxMinor: minor.optional(),
  action: z.strictObject({
    sphere: settableSphere.optional(), category: categoryId.optional(),
    /** Required with «Не учитывать», as for the owner's own label. */
    reason: z.string().trim().min(1).max(200).optional(),
  }),
});
export type RuleBody = z.output<typeof ruleBody>;
export const rule = ruleBody.extend({ id: z.uuid().or(z.string().regex(/^[a-z0-9-]{1,64}$/u)) });
export type Rule = z.output<typeof rule>;

/** Descriptions are compared within this many characters. */
export const describedLength = 1000;
const maxAlternatives = 20;

/** Case and Unicode form do not matter: «é» typed as one code point or as «e» with an accent is the same letter. */
const fold = (text: string) => text.normalize("NFC").toLocaleLowerCase("ru").normalize("NFC");

/** A pattern as alternatives of literal pieces; `*` separates the pieces. */
function compilePattern(text: string) {
  const alternatives = text.split("|").map(alternative => fold(alternative).split("*"));
  if (alternatives.length > maxAlternatives) throw new RuleError(`В шаблоне больше ${maxAlternatives} вариантов.`);
  if (alternatives.some(pieces => pieces.every(piece => piece.trim() === ""))) {
    throw new RuleError("Каждый вариант шаблона должен содержать текст, а не только «*».");
  }
  return alternatives.map(pieces => pieces.filter(piece => piece !== ""));
}

/**
 * The pieces in order, each found after the previous one. Taking the leftmost occurrence of every piece is enough
 * for an unanchored pattern, so the work is a few `indexOf` passes over the text: linear, without backtracking.
 */
function matchesPieces(text: string, pieces: readonly string[]) {
  let from = 0;
  for (const piece of pieces) {
    const at = text.indexOf(piece, from);
    if (at < 0) return false;
    from = at + piece.length;
  }
  return true;
}

/**
 * A pattern's own matching on a whole folded text, without the `describedLength` cut: what the load test measures (recheck 3
 * of small slice 18 — on 1000 characters even a quadratic search takes milliseconds).
 */
export function patternMatcher(pattern: string) {
  const alternatives = compilePattern(pattern);
  return (text: string) => alternatives.some(pieces => matchesPieces(fold(text), pieces));
}

/** Validates a rule before it is saved; the action must set a sphere or a category. */
export function checkRule(value: unknown): Rule {
  const parsed = rule.safeParse(value);
  if (!parsed.success) throw new RuleError("Правило заполнено неверно.");
  const result = parsed.data;
  if (!result.action.sphere && !result.action.category) throw new RuleError("Правило должно ставить сферу или категорию.");
  if (result.action.sphere === "excluded" && !result.action.reason) {
    throw new RuleError("Укажите причину, почему операции правила не учитываются.");
  }
  if (result.action.reason && result.action.sphere !== "excluded") {
    throw new RuleError("Причина ставится только со сферой «Не учитывать».");
  }
  if (result.match.kind === "pattern") compilePattern(result.match.text);
  if (result.minMinor && result.maxMinor && BigInt(result.minMinor) > BigInt(result.maxMinor)) {
    throw new RuleError("Нижняя граница суммы больше верхней.");
  }
  return result;
}

type Operation = { account: string; minor: string; currency: string; description: string };

function matcher(value: Pick<Rule, "match">) {
  if (value.match.kind === "pattern") {
    const alternatives = compilePattern(value.match.text);
    return (text: string) => alternatives.some(pieces => matchesPieces(text, pieces));
  }
  const needle = fold(value.match.text);
  return (text: string) => text.includes(needle);
}

/** A rule's condition on its own, for a raw description (the subscriptions' description templates). */
export function textMatcher(match: Rule["match"]) {
  const test = matcher({ match });
  return (description: string) => test(fold(description.slice(0, describedLength)));
}

export function ruleMatcher(rules: readonly Rule[], categories: readonly Category[]) {
  const types = new Map(categories.map(row => [row.id, row.type]));
  const compiled = rules.map(value => ({ value, test: matcher(value) }));
  return (operation: Operation): Rule | null => {
    const absolute = operation.minor.replace(/^-/u, "");
    const debit = operation.minor.startsWith("-");
    const text = fold(operation.description.slice(0, describedLength));
    for (const { value, test } of compiled) {
      if (value.account && value.account !== operation.account) continue;
      if (value.currency && value.currency !== operation.currency) continue;
      if (value.sign && (value.sign === "debit") !== debit) continue;
      if (value.minMinor && BigInt(absolute) < BigInt(value.minMinor)) continue;
      if (value.maxMinor && BigInt(absolute) > BigInt(value.maxMinor)) continue;
      const type = value.action.category ? types.get(value.action.category) : undefined;
      if (value.action.category && (!type || !signAllows(type, operation.minor))) continue;
      if (test(text)) return value;
    }
    return null;
  };
}

export const firstMatch = (rules: readonly Rule[], operation: Operation, categories: readonly Category[]) =>
  ruleMatcher(rules, categories)(operation);
