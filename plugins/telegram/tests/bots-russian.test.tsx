// @vitest-environment jsdom
// Мини-приложения и боты: создание чата целыми фразами по виду, статусы создания бота, ответы на действия бота.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MiniAppDialog, MiniAppSessionActions } from "../src/ui/mini-app.tsx";

const ru = makeTelegramTranslator("ru");
beforeEach(() => Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } }));
afterEach(cleanup);

async function requestChat(actions: Record<string, unknown>) {
  render(<TelegramLocaleProvider preference="ru"><MiniAppSessionActions.Provider value={{ close: async () => true, writeAccess: async () => "unavailable", ...actions } as never}>
    <MiniAppDialog target={{ label: "Fixture app" }} launch={async () => ({ url: "https://fixture.example.com/#request", session: "mini-app" })} close={vi.fn()} />
  </MiniAppSessionActions.Provider></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: ru("Open Mini App") }));
  const frame = await screen.findByTitle<HTMLIFrameElement>(ru("Telegram Mini App content"));
  window.dispatchEvent(new MessageEvent("message", { origin: "null", source: frame.contentWindow,
    data: JSON.stringify({ eventType: "web_app_request_chat", eventData: { req_id: "create" } }) }));
}

test.each([
  ["group", false, "Создать частную группу", "Название новой группы", "Создать группу", undefined],
  ["channel", true, "Создать публичный канал", "Название нового канала", "Создать канал", "Любой сможет найти этот канал по его публичному имени."],
  ["forum", true, "Создать публичный форум", "Название нового форума", "Создать форум", "Любой сможет найти этот форум по его публичному имени."],
  ["forum", false, "Создать частный форум", "Название нового форума", "Создать форум", undefined],
  ["channel", false, "Создать частный канал", "Название нового канала", "Создать канал", undefined],
  ["group", true, "Создать публичную группу", "Название новой группы", "Создать группу", "Любой сможет найти эту группу по её публичному имени."],
] as const)("offers to create a %s (public: %s) in whole Russian phrases", async (creation, isPublic, summary, field, button, note) => {
  await requestChat({ previewChatRequest: async () => ({ confirmation: "review", bot: "@FixtureBot", kind: creation === "channel" ? "channel" : "group", max: 1, fields: [], creation,
    ...(isPublic && { requiresUsername: true }) }), findRequestedChats: async () => [], createRequestedChat: vi.fn(), shareRequestedChats: vi.fn() });
  const details = (await screen.findByText(summary, { selector: "summary" })).closest("details")!;
  details.open = true;
  expect(within(details).getByRole("textbox", { name: field })).toBeTruthy();
  expect(within(details).getByRole("button", { name: button })).toBeTruthy();
  if (note) expect(within(details).getByText(note)).toBeTruthy();
});

test.each([
  ["createdAndShared", "Бот @chosen_bot создан и передан управляющему боту."],
  ["createdUnconfirmed", "Бот @chosen_bot создан. Telegram не подтвердил передачу его управляющему боту."],
] as const)("reports a managed bot result (%s) with its username", async (result, expected) => {
  await requestChat({ previewChatRequest: async () => ({ confirmation: "review", bot: "@FixtureManager", kind: "managedBot", suggestedName: "Name", suggestedUsername: "chosen_bot" }),
    createManagedBot: async () => result });
  const review = await screen.findByRole("region", { name: ru("Create a managed Telegram bot") });
  fireEvent.submit(within(review).getByRole("button", { name: ru("Create managed bot") }).closest("form")!);
  expect(await screen.findByText(expected)).toBeTruthy();
});

test.each([
  ["Game sent.", "Игра отправлена."],
  ["The bot or destination changed. Open the game link again.", "Бот или получатель изменился. Откройте ссылку на игру ещё раз."],
  ["Telegram could not send this game.", "Telegram не смог отправить эту игру."],
  ["This bot button changed. Wait for the updated message.", "Эта кнопка бота изменилась. Дождитесь обновления сообщения."],
  ["Telegram could not run this bot action.", "Telegram не смог выполнить действие бота."],
  ["Telegram did not confirm the bot action.", "Telegram не подтвердил действие бота."],
  ["Mini App file saved.", "Файл мини-приложения сохранён."],
  ["Could not finish saving the Mini App file.", "Не удалось сохранить файл мини-приложения до конца."],
  ["Create group", "Создать группу"],
])("translates %s", (english, russian) => {
  expect(ru(english)).toBe(russian);
});
