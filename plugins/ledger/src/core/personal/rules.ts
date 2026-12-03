// Auto-labelling rules: an ordered list, the first rule whose condition holds labels the operation.
import { z } from "zod";
import { categoryId, signAllows, type Category } from "./categories.ts";
import { settableSphere } from "./label.ts";

export class RuleError extends Error {}

const minor = z.string().regex(/^(0|[1-9][0-9]{0,17})$/u);
export const ruleBody = z.strictObject({
  match: z.strictObject({ kind: z.enum(["contains", "regex"]), text: z.string().min(1).max(200) }),
  account: z.string().min(1).max(256).optional(),
  sign: z.enum(["debit", "credit"]).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/u).optional(),
  /** Bounds of the absolute amount in minor units, both inclusive. */
  minMinor: minor.optional(),
  maxMinor: minor.optional(),
  action: z.strictObject({ sphere: settableSphere.optional(), category: categoryId.optional() }),
});
export type RuleBody = z.output<typeof ruleBody>;
export const rule = ruleBody.extend({ id: z.uuid().or(z.string().regex(/^[a-z0-9-]{1,64}$/u)) });
export type Rule = z.output<typeof rule>;

/** Descriptions are compared within this many characters: an expression never runs over unbounded text. */
export const describedLength = 1000;

/**
 * Refuses what makes a backtracking engine explode or is not needed for descriptions: back-references, lookaround,
 * and a quantified group that itself holds a quantifier or an alternation (`(a+)+`, `(a|ab)*`).
 */
function checkPattern(text: string) {
  if (text.length > 200) throw new RuleError("Регулярное выражение длиннее 200 знаков.");
  try {
    new RegExp(text, "iu");
  } catch {
    throw new RuleError("Регулярное выражение не читается.");
  }
  const groups: { risky: boolean }[] = [{ risky: false }];
  let inClass = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\\") {
      const next = text[index + 1] ?? "";
      if (!inClass && (/[1-9]/u.test(next) || next === "k")) throw new RuleError("Обратные ссылки в правилах не поддерживаются.");
      index++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "(") {
      if (text[index + 1] === "?" && text[index + 2] !== ":") throw new RuleError("Проверки вперёд и назад в правилах не поддерживаются.");
      groups.push({ risky: false });
      continue;
    }
    const top = groups[groups.length - 1];
    if (char === "|") {
      top.risky = true;
      continue;
    }
    if (char === ")") {
      const closed = groups.pop()!;
      const quantified = /[*+?{]/u.test(text[index + 1] ?? "");
      if (quantified && closed.risky) throw new RuleError("Вложенные повторы в регулярном выражении могут зависнуть.");
      // A group that holds a repeat or an alternation makes its enclosing group risky too.
      groups[groups.length - 1].risky ||= closed.risky || quantified;
      continue;
    }
    if (/[*+?{]/u.test(char) && index > 0) top.risky = true;
  }
}

/** Validates a rule before it is saved; the action must set a sphere or a category. */
export function checkRule(value: unknown): Rule {
  const parsed = rule.safeParse(value);
  if (!parsed.success) throw new RuleError("Правило заполнено неверно.");
  const result = parsed.data;
  if (!result.action.sphere && !result.action.category) throw new RuleError("Правило должно ставить сферу или категорию.");
  if (result.match.kind === "regex") checkPattern(result.match.text);
  if (result.minMinor && result.maxMinor && BigInt(result.minMinor) > BigInt(result.maxMinor)) {
    throw new RuleError("Нижняя граница суммы больше верхней.");
  }
  return result;
}

type Operation = { account: string; minor: string; currency: string; description: string };

function matcher(value: Rule) {
  if (value.match.kind === "regex") {
    const expression = new RegExp(value.match.text, "iu");
    return (text: string) => expression.test(text);
  }
  const needle = value.match.text.toLocaleLowerCase("ru");
  return (text: string) => text.toLocaleLowerCase("ru").includes(needle);
}

export function ruleMatcher(rules: readonly Rule[], categories: readonly Category[]) {
  const types = new Map(categories.map(row => [row.id, row.type]));
  const compiled = rules.map(value => ({ value, test: matcher(value) }));
  return (operation: Operation): Rule | null => {
    const absolute = operation.minor.replace(/^-/u, "");
    const debit = operation.minor.startsWith("-");
    const text = operation.description.slice(0, describedLength);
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
