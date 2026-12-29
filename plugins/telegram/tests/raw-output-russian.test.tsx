// @vitest-environment jsdom
// Значения из таблиц и перечислений выводятся на языке интерфейса, а не как есть.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { miniAppAdministratorRightLabels } from "../src/core/contract.ts";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MiniAppDialog, MiniAppSessionActions } from "../src/ui/mini-app.tsx";
import { StoryAudienceEditor } from "../src/ui/stories.tsx";

const ru = makeTelegramTranslator("ru");
beforeEach(() => Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } }));
afterEach(cleanup);

test("shows the requested administrator rights and fields in Russian before sharing", async () => {
  render(<TelegramLocaleProvider preference="ru"><MiniAppSessionActions.Provider value={{ close: async () => true, writeAccess: async () => "unavailable",
    previewChatRequest: async () => ({ confirmation: "r", bot: "@FixtureBot", kind: "group", max: 1, fields: ["name", "username", "photo"],
      botAccess: { kind: "administrator", rights: Object.keys(miniAppAdministratorRightLabels) } }), findRequestedChats: async () => [], shareRequestedChats: vi.fn() } as never}>
    <MiniAppDialog target={{ label: "Fixture app" }} launch={async () => ({ url: "https://fixture.example.com/#request", session: "mini-app" })} close={vi.fn()} />
  </MiniAppSessionActions.Provider></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: ru("Open Mini App") }));
  const frame = await screen.findByTitle<HTMLIFrameElement>(ru("Telegram Mini App content"));
  window.dispatchEvent(new MessageEvent("message", { origin: "null", source: frame.contentWindow,
    data: JSON.stringify({ eventType: "web_app_request_chat", eventData: { req_id: "share" } }) }));
  const list = await screen.findByRole("list", { name: "Запрошенные права администратора" });
  expect(Array.from(list.querySelectorAll("li"), (row) => row.textContent)).toEqual([
    "Управление чатом", "Изменение информации о чате", "Удаление сообщений", "Приглашение пользователей", "Ограничение участников",
    "Управление администраторами", "Закрепление сообщений", "Управление темами", "Управление тегами участников", "Публикация сообщений в канале",
    "Изменение сообщений канала", "Управление личными сообщениями канала", "Анонимность", "Управление опубликованными историями", "Удаление историй",
    "Управление видеочатами", "Публикация историй", "Отправка приветственных сообщений"]);
  expect(screen.getByText((_text, element) => element?.tagName === "P" && element.textContent === "Telegram передаст идентификаторы выбранных пользователей и чатов и запрошенные поля (имя, имя пользователя, фото).")).toBeTruthy();
});

test("offers who sees a story in Russian, in the order of the values", () => {
  render(<TelegramLocaleProvider preference="ru"><StoryAudienceEditor audience="contacts" save={async () => "saved" as const} /></TelegramLocaleProvider>);
  expect(screen.getAllByRole<HTMLOptionElement>("option").map((option) => [option.value, option.textContent]))
    .toEqual([["contacts", "Мои контакты"], ["closeFriends", "Близкие друзья"], ["everyone", "Все"]]);
});
