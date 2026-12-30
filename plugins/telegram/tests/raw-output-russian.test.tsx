// @vitest-environment jsdom
// Значения из таблиц и перечислений выводятся на языке интерфейса, а не как есть.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { groupPermissionLabels, miniAppAdministratorRightLabels } from "../src/core/contract.ts";
import { ChatActivityIndicator } from "../src/ui/chat-activity.tsx";
import { GroupPermissions } from "../src/ui/group-permissions.tsx";
import { KeyboardShortcutList } from "../src/ui/keyboard-shortcuts.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MiniAppDialog, MiniAppSessionActions } from "../src/ui/mini-app.tsx";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";
import { PublicDiscovery } from "../src/ui/public-discovery.tsx";
import { StarTransactions } from "../src/ui/star-subscriptions.tsx";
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
    "Управление администраторами", "Закрепление сообщений", "Управление темами", "Управление метками участников", "Публикация сообщений в канале",
    "Изменение сообщений канала", "Управление личными сообщениями канала", "Анонимность", "Управление опубликованными историями", "Удаление историй",
    "Управление видеочатами", "Публикация историй", "Отправка приветственных сообщений"]);
  expect(screen.getByText((_text, element) => element?.tagName === "P" && element.textContent === "Telegram передаст идентификаторы выбранных пользователей и чатов и запрошенные поля (имя, имя пользователя, фото).")).toBeTruthy();
});

test("offers who sees a story in Russian, in the order of the values", () => {
  render(<TelegramLocaleProvider preference="ru"><StoryAudienceEditor audience="contacts" save={async () => "saved" as const} /></TelegramLocaleProvider>);
  expect(screen.getAllByRole<HTMLOptionElement>("option").map((option) => [option.value, option.textContent]))
    .toEqual([["contacts", "Мои контакты"], ["closeFriends", "Близкие друзья"], ["everyone", "Все"]]);
});

test("shows why a gift cannot be sent in Russian, and leaves Telegram's own wording", async () => {
  for (const [reason, shown] of [["The gift is sold out.", "Подарок распродан."], ["Ответ самого Telegram", "Ответ самого Telegram"]]) {
    render(<TelegramLocaleProvider preference="ru"><ProfileGifts id="42" actions={{ collections: async () => [],
      catalog: async () => [{ id: "13", title: "Торт", stars: 25, premiumOnly: false }], quote: async () => ({ state: "unavailable" as const, reason: reason! }),
      load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Подарки" }));
    fireEvent.click(screen.getByRole("button", { name: "Открыть каталог подарков" }));
    fireEvent.click(await screen.findByRole("button", { name: "Проверить наличие Торт" }));
    expect(await screen.findByText(shown!)).toBeTruthy();
    cleanup();
  }
});

test("names the kind of a Stars transaction in Russian", async () => {
  render(<TelegramLocaleProvider preference="ru"><StarTransactions load={async () => ({ next: "", transactions: ["Gift purchase", "Paid reaction", "Stars transaction"].map((label, index) =>
    ({ id: String(index), date: 1700000000 + index, refund: false, label, amount: { stars: 1, nanostars: 0 } })) })} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Показать операции со звёздами" }));
  const list = await screen.findByRole("list", { name: "Операции со звёздами" });
  expect(Array.from(list.querySelectorAll("li"), (row) => row.firstChild?.textContent)).toEqual(["Покупка подарка", "Платная реакция", "Операция со звёздами"]);
});

test("asks about searching public discovery in whole phrases", async () => {
  render(<TelegramLocaleProvider preference="ru"><PublicDiscovery mode="groups" query="" search={async () => []} openChat={() => {}} /></TelegramLocaleProvider>);
  expect(screen.getByRole("list", { name: "Публичные группы Telegram" })).toBeTruthy();
  expect(screen.getByText("Найдите публичные группы Telegram по названию или имени пользователя. Можно также вставить публичную ссылку Telegram.")).toBeTruthy();
});

test.each([
  ["typing", undefined, "Печатает…"], ["voice", undefined, "Записывает голосовое сообщение…"], ["video", undefined, "Записывает видео…"],
  ["uploading", undefined, "Отправляет файл…"], ["uploading", 40, "Отправляет файл… 40%"],
])("says what the other person is doing: %s %s", (activity, progress, expected) => {
  let emit!: (event: unknown) => void;
  render(<TelegramLocaleProvider preference="ru"><ChatActivityIndicator chatId="42" subscribe={((listener: (event: unknown) => void) => { emit = listener; return () => {}; }) as never} /></TelegramLocaleProvider>);
  act(() => emit({ chatId: "42", sender: { kind: "user", id: "7" }, activity, progress }));
  expect(screen.getByRole("status").textContent).toBe(expected);
});

test("lists what members may do in one form", async () => {
  const values = Object.fromEntries(Object.keys(groupPermissionLabels).map((key) => [key, true]));
  render(<TelegramLocaleProvider preference="ru"><GroupPermissions chatId="42" actions={{ load: async () => ({ editable: true, values, revision: "a".repeat(64) }) as never, save: async () => "saved" }} /></TelegramLocaleProvider>);
  const panel = screen.getByRole("group");
  (panel as HTMLDetailsElement).open = true;
  fireEvent(panel, new Event("toggle"));
  await screen.findByRole("checkbox", { name: "Создание тем" });
  expect(screen.getAllByRole("checkbox").map((box) => box.closest("label")!.textContent!.trim())).toEqual([
    "Отправка сообщений", "Отправка сообщений", "Отправка медиа", "Отправка аудио", "Отправка файлов", "Отправка фотографий", "Отправка видео",
    "Отправка видеосообщений", "Отправка голосовых сообщений", "Отправка опросов", "Отправка стикеров и GIF", "Предпросмотр ссылок", "Предпросмотр ссылок",
    "Реакции на сообщения", "Изменение своей метки участника", "Изменение информации о группе", "Приглашение пользователей", "Закрепление сообщений", "Создание тем"]);
});

test("writes key names in the shortcut list as they are on the keyboard", () => {
  render(<TelegramLocaleProvider preference="ru"><KeyboardShortcutList /></TelegramLocaleProvider>);
  const keys = Array.from(document.querySelectorAll("kbd"), (key) => key.textContent!);
  for (const name of ["Enter", "Shift+Enter", "⌘/Ctrl+Enter", "Esc", "Space", "Home/End", "⌘/Ctrl+Page Up/Down", "Alt+Shift+I"]) expect(keys).toContain(name);
  expect(keys.filter((key) => /[А-Яа-яЁё]/u.test(key))).toEqual(["Удерживать Space"]);
});

test.each([["Telegram Business", "Telegram для бизнеса"], ["Yellow", "Жёлтый"]])("words %s", (english, russian) => {
  expect(ru(english)).toBe(russian);
});
