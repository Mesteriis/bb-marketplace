// @vitest-environment jsdom
// Мини-приложения, боты и звонки: подпись называет то, что делает элемент.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ru from "../src/ui/i18n/ru.json";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ManagedBotCreation } from "../src/ui/managed-bot-creation.tsx";

afterEach(cleanup);

test("asks to create a managed bot in one Russian sentence with a free-form name field", () => {
  render(<TelegramLocaleProvider preference="ru"><ManagedBotCreation review={{ confirmation: "r", bot: "@FixtureManager", suggestedName: "", suggestedUsername: "" } as never}
    busy={false} submit={() => {}} cancel={() => {}} /></TelegramLocaleProvider>);
  expect(screen.getByText("@FixtureManager").closest("p")?.textContent).toBe("Telegram создаст в вашем аккаунте бота, а @FixtureManager будет им управлять.");
  expect(screen.getByRole("textbox", { name: "Имя бота" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Имя пользователя бота" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Создать управляемого бота" })).toBeTruthy();
});

test.each([
  ["Unmute microphone", "Включить микрофон"],
  ["Mute microphone", "Выключить микрофон"],
  ["Turn camera on", "Включить камеру"],
  ["Turn camera off", "Выключить камеру"],
  ["Reload Mini App", "Перезагрузить мини-приложение"],
  ["Close scanner", "Закрыть сканер"],
  ["Telegram call", "Звонок Telegram"],
  ["Bot reply keyboard", "Клавиатура ответов бота"],
  ["Cannot reply in this chat.", "Бот не может отвечать в этом чате."],
  ["Attachment menu", "Меню вложений"],
  ["Open bot chat", "Открыть чат с ботом"],
  ["Resume bot", "Возобновить бота"],
])("says what %s does", (english, russian) => {
  expect(makeTelegramTranslator("ru")(english)).toBe(russian);
});

test("leaves no «Mini App» in the Russian dictionary", () => {
  expect(Object.values(ru as Record<string, string>).filter((value) => /Mini App|ини приложен/i.test(value))).toEqual([]);
});

test("names the sidebar with one term", () => {
  const values = Object.values(ru as Record<string, string>);
  expect(values.filter((value) => /боков\S* меню/i.test(value))).toEqual([]);
});

test.each([
  ["Could not save incoming call settings. Reload to check its current value.", "Не удалось сохранить настройки входящих звонков. Обновите, чтобы проверить текущее значение."],
  ["Granted access for this session", "Доступ выдан на этот сеанс"],
])("words %s", (english, russian) => {
  expect(makeTelegramTranslator("ru")(english)).toBe(russian);
});
