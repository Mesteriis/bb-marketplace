// Подписи после чисел склоняются по Intl.PluralRules языка интерфейса.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import forms from "../src/ui/i18n/ru-plural.json";
import { makeTelegramPlural } from "../src/ui/i18n/index.tsx";

const counts = [0, 1, 2, 5, 11, 21, 22, 25, 101, 111];

test("picks the Russian form of a noun for every kind of number", () => {
  const plural = makeTelegramPlural("ru");
  expect(counts.map((count) => `${count} ${plural(count, "vote", "votes")}`)).toEqual([
    "0 голосов", "1 голос", "2 голоса", "5 голосов", "11 голосов", "21 голос", "22 голоса", "25 голосов", "101 голос", "111 голосов",
  ]);
  expect(counts.map((count) => `${count} ${plural(count, "message", "messages")}`)).toEqual([
    "0 сообщений", "1 сообщение", "2 сообщения", "5 сообщений", "11 сообщений", "21 сообщение", "22 сообщения", "25 сообщений",
    "101 сообщение", "111 сообщений",
  ]);
  // A fraction takes the form used after 2 to 4.
  expect(plural(1.5, "vote", "votes")).toBe("голоса");
});

test("fills whole sentences and keeps their number inside the form", () => {
  const plural = makeTelegramPlural("ru");
  expect([1, 2, 5].map((count) => plural(count, "Sign out {0} other session?", "Sign out {0} other sessions?", [count])))
    .toEqual(["Завершить 1 другой сеанс?", "Завершить 2 других сеанса?", "Завершить 5 других сеансов?"]);
});

test("leaves English as it was: one takes the first key, every other number the second", () => {
  const plural = makeTelegramPlural("en");
  expect(counts.map((count) => plural(count, "vote", "votes"))).toEqual(
    ["votes", "vote", "votes", "votes", "votes", "votes", "votes", "votes", "votes", "votes"]);
  expect(plural(2, "Sign out {0} other session?", "Sign out {0} other sessions?", [2])).toBe("Sign out 2 other sessions?");
});

test("falls back to the dictionary when a key has no forms", () => {
  const plural = makeTelegramPlural("ru");
  expect(plural(2, "chat", "Stickers")).toBe("Стикеры");
  expect(plural(2, "unknown fixture", "unknown fixtures")).toBe("unknown fixtures");
});

test("has three Russian forms for every key the interface counts with", () => {
  const source = resolve(import.meta.dirname, "../src");
  const used = new Set<string>();
  const leftovers: string[] = [];
  function walk(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!path.endsWith(".tsx")) continue;
      const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "plural") {
          const key = node.arguments[2];
          if (key && ts.isStringLiteral(key)) used.add(key.text);
        }
        // `n === 1 ? tr("noun") : tr("nouns")` builds a label without the Russian forms.
        if (ts.isConditionalExpression(node) && /===\s*1$/.test(node.condition.getText())
          && /^tr\("[a-z][^"]*"\)$/.test(node.whenTrue.getText()) && node.whenTrue.getText() !== 'tr("a user or bot")') {
          leftovers.push(`${entry.name}: ${node.whenTrue.getText()}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
  }
  walk(source);
  expect(leftovers).toEqual([]);
  expect(used.size).toBeGreaterThan(0);
  expect([...used].filter((key) => (forms as Record<string, string[]>)[key]?.length !== 3)).toEqual([]);
});
