// Подписи после чисел склоняются по Intl.PluralRules языка интерфейса.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import forms from "../src/ui/i18n/ru-plural.json";
import { makeTelegramPlural, makeTelegramTranslator } from "../src/ui/i18n/index.tsx";
import { displayMessageText } from "../src/ui/i18n/message-labels.ts";
import { formatStarBillingPeriod } from "../src/ui/star-subscriptions.tsx";
import { storyStealthPeriod } from "../src/ui/stories.tsx";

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
      if (!/\.tsx?$/.test(path)) continue;
      const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /(^|\.)plural$/.test(node.expression.getText())) {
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
  expect([...used].filter((key) => (forms as Record<string, string[]>)[key.trim()]?.length !== 3)).toEqual([]);
});

// Фраза с числом склоняется целиком; английское слово из кода в неё не попадает.
test.each([
  ["Queue {0} {1}", ["В очередь: {0} вложение", "В очередь: {0} вложения", "В очередь: {0} вложений"]],
  ["Report {0} selected {1} in", ["Пожаловаться на {0} выбранное сообщение в", "Пожаловаться на {0} выбранных сообщения в", "Пожаловаться на {0} выбранных сообщений в"]],
  ["Auto-delete after {0} days.", ["Автоудаление через {0} день.", "Автоудаление через {0} дня.", "Автоудаление через {0} дней."]],
  [", from {0} Stars", [", от {0} звезды", ", от {0} звёзд", ", от {0} звёзд"]],
  ["Current price: {0} Stars", ["Текущая цена: {0} звезда", "Текущая цена: {0} звезды", "Текущая цена: {0} звёзд"]],
  ["Send album for {0} Stars", ["Отправить альбом за {0} звезду", "Отправить альбом за {0} звезды", "Отправить альбом за {0} звёзд"]],
  ["{0} Stars", ["{0} звезда", "{0} звезды", "{0} звёзд"]],
  ["{0} Stars every {1}. Renews until canceled.", ["{0} звезда · каждые {1}. Продлевается до отмены.", "{0} звезды · каждые {1}. Продлевается до отмены.", "{0} звёзд · каждые {1}. Продлевается до отмены."]],
  ["{0} files", ["{0} файл", "{0} файла", "{0} файлов"]],
  ["{0} messages", ["{0} сообщение", "{0} сообщения", "{0} сообщений"]],
  ["{0}: {1} Stars", ["{0}: {1} звезда", "{0}: {1} звезды", "{0}: {1} звёзд"]],
  ["{0} unread messages", ["{0} непрочитанное сообщение", "{0} непрочитанных сообщения", "{0} непрочитанных сообщений"]],
  ["{0} unread reactions", ["{0} непрочитанная реакция", "{0} непрочитанные реакции", "{0} непрочитанных реакций"]],
  ["{0} unread mentions", ["{0} непрочитанное упоминание", "{0} непрочитанных упоминания", "{0} непрочитанных упоминаний"]],
  ["{0} participants active…", ["{0} участник активен…", "{0} участника активны…", "{0} участников активны…"]],
  ["up to {0} users or bots", ["до {0} пользователя или бота", "до {0} пользователей или ботов", "до {0} пользователей или ботов"]],
  [" · {0} members", [" · {0} участник", " · {0} участника", " · {0} участников"]],
  [" · {0} expired subscriptions", [" · {0} истёкшая подписка", " · {0} истёкшие подписки", " · {0} истёкших подписок"]],
  [" · {0} unread", [" · {0} непрочитанное", " · {0} непрочитанных", " · {0} непрочитанных"]],
  [" · {0} pending", [" · {0} ожидает", " · {0} ожидают", " · {0} ожидают"]],
] as const)("declines %s", (key, [one, few, many]) => {
  const plural = makeTelegramPlural("ru");
  const shape = [many, one, few, many, many, one, few, many, one, many];
  const values = (count: number) => key.startsWith("{0}:") ? ["день", count] : [count, "слово"];
  expect(counts.map((count) => plural(count, key, key, values(count)))).toEqual(
    shape.map((form, index) => form.replace("{0}", String(values(counts[index]!)[0])).replace("{1}", String(values(counts[index]!)[1]))));
  // English keeps the sentence it had.
  expect(makeTelegramPlural("en")(1, key, key, [1, "s"])).toBe(key.replace("{0}", "1").replace("{1}", "s"));
});

test("declines the units and points inside service messages", () => {
  const ru = makeTelegramTranslator("ru");
  const read = (text: string) => displayMessageText({ id: "1", text, author: "", time: "", service: true }, ru);
  expect([1, 2, 5, 21].map((count) => read(`Message auto-delete set to ${count} day${count === 1 ? "" : "s"}`)))
    .toEqual(["Таймер автоудаления: 1 день", "Таймер автоудаления: 2 дня", "Таймер автоудаления: 5 дней", "Таймер автоудаления: 21 день"]);
  expect([1, 2, 5].map((count) => read(`Message auto-delete set to ${count} minute${count === 1 ? "" : "s"}`)))
    .toEqual(["Таймер автоудаления: 1 минута", "Таймер автоудаления: 2 минуты", "Таймер автоудаления: 5 минут"]);
  expect(["Scored 1 point in a game", "Scored 2 points in a game", "Scored 1,005 points in a game"].map(read))
    .toEqual(["Набрано 1 очко в игре", "Набрано 2 очка в игре", "Набрано 1,005 очков в игре"]);
  const en = makeTelegramTranslator("en");
  expect(displayMessageText({ id: "1", text: "Scored 2 points in a game", author: "", time: "", service: true }, en)).toBe("Scored 2 points in a game");
  expect(displayMessageText({ id: "1", text: "Message auto-delete set to 1 hour", author: "", time: "", service: true }, en)).toBe("Message auto-delete set to 1 hour");
});

test("translates the words a paid send button is built from and drops the English plural suffix", () => {
  const ru = makeTelegramTranslator("ru");
  expect(ru.plural(5, "{0} {1} for {2} Stars", "{0} {1} for {2} Stars", [ru("Publish"), ru("photo"), 5]))
    .toBe("Опубликовать фото за 5 звёзд");
  expect(ru.plural(1, "{0} {1} for {2} Stars", "{0} {1} for {2} Stars", [ru("Schedule"), ru("album"), 1]))
    .toBe("Отложить альбом за 1 звезду");
  expect([ru("Could not find {0}s.", [ru("sticker pack")]), ru("Could not load {0}s.", [ru("emoji pack")])])
    .toEqual(["Не удалось найти: набор стикеров.", "Не удалось загрузить: набор эмодзи."]);
  expect(ru("{0} unfinished, {1} paused, {2} completed", [1, 2, 5])).toBe("Незавершено: 1, на паузе: 2, завершено: 5");
});

// Срок подписки и режима невидимки пишется на языке интерфейса; английский прежний.
test("writes billing and stealth periods in the interface language", () => {
  expect([2592000, 86400, 7200, 300].map((seconds) => formatStarBillingPeriod(seconds, "ru"))).toEqual(["30 дней", "1 день", "2 часа", "5 минут"]);
  expect([2592000, 86400].map((seconds) => formatStarBillingPeriod(seconds, "en"))).toEqual(["30 days", "1 day"]);
  expect([storyStealthPeriod(300, "ru"), storyStealthPeriod(1500, "ru"), storyStealthPeriod(45, "ru")]).toEqual(["5 минут", "25 минут", "45 секунд"]);
  expect(makeTelegramTranslator("ru")("Could not load more archived {0}s.", ["набор стикеров"])).toBe("Не удалось загрузить остальное из архива: набор стикеров.");
});
