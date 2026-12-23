// @vitest-environment jsdom
// Фразы, склеенные с подставляемым словом: по-русски и само слово.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MessageEdit } from "../src/ui/message-edit.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { StickerPackLibrary } from "../src/ui/sticker-pack-library.tsx";
import { StickerPackDiscovery } from "../src/ui/sticker-pack-discovery.tsx";
import russian from "../src/ui/i18n/ru.json" with { type: "json" };

afterEach(cleanup);

test("names the replaced attachment kind in Russian", () => {
  render(<TelegramLocaleProvider preference="ru"><MessageEdit draft={{ message: { id: "1", text: "a", author: "", time: "" }, text: "a", busy: false } as never}
    change={vi.fn()} cancel={vi.fn()} save={vi.fn()} replacePhoto={vi.fn()} /></TelegramLocaleProvider>);
  expect(screen.getByLabelText("Выберите замену: фото")).toBeTruthy();
});

test("names the group being opened after a migration in Russian", async () => {
  const chat = { id: "-44", name: "Новая группа", initials: "Н", color: "#246dbd", subtitle: "Group", messages: [] };
  const loadHistory = vi.fn(async (_id: string, before?: string) => before
    ? { messages: [], before: null, predecessor: { id: "-43", title: "Старая группа" } }
    : { messages: [{ id: "9", text: "Current fixture", author: "", time: "" }], before: "9" });
  render(<TelegramLocaleProvider preference="ru"><TelegramPage live={{
    chats: [chat], folders: [], list: "main", selectList: () => {}, refresh: () => {}, loading: false, error: "",
    liveRevision: 0, findChats: async () => [], loadHistory, loadNotificationChat: async () => { throw new Error("fixture"); }, sendText: vi.fn(),
  }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Новая группа/ }));
  await screen.findByText("Current fixture");
  fireEvent.click(screen.getByRole("button", { name: "Загрузить предыдущие сообщения" }));
  fireEvent.click(await screen.findByRole("button", { name: "Открыть прежнюю группу" }));
  expect((await screen.findByText(/^Не удалось открыть/)).textContent).toBe("Не удалось открыть прежнюю группу.");
});

test("names sticker packs in Russian without an English plural ending", async () => {
  render(<TelegramLocaleProvider preference="ru"><StickerPackLibrary onChanged={() => {}} actions={{
    installed: async () => [{ id: "5", title: "Котики" }], archived: async () => ({ packs: [], next: null }), change: async () => "unavailable" }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Управление наборами стикеров" }));
  fireEvent.click(await screen.findByRole("button", { name: "Удалить Котики" }));
  expect(screen.getByRole("group", { name: "Удалить набор стикеров" }).querySelector("p")?.textContent).toBe("Удалить Котики из ваших наборов стикеров?");
  fireEvent.click(screen.getByRole("button", { name: "В архиве" }));
  expect((await screen.findByText(/^Нет /)).textContent).toBe("Нет архивных наборов стикеров.");
});

test("keeps the punctuation that closes the sentence around an inserted name", () => {
  const lost = Object.entries(russian).filter(([key, value]) => {
    const mark = /^[?).,;!·]+/.exec(key)?.[0];
    return mark !== undefined && !value.startsWith(mark);
  }).map(([key]) => key);
  expect(lost).toEqual([]);
});

test("names sticker pack discovery in Russian without an English plural ending", async () => {
  render(<TelegramLocaleProvider preference="ru"><StickerPackDiscovery actions={{
    find: async () => ({ packs: [], next: null }), load: async () => null, install: async () => "unavailable" }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Обзор наборов стикеров" }));
  expect(await screen.findByText("Наборы стикеров не найдены.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Найти наборы стикеров" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Популярные наборы стикеров" })).toBeTruthy();
  expect(screen.getByLabelText("Название набора стикеров")).toBeTruthy();
});

test("reports what happened to a sticker pack in Russian", async () => {
  render(<TelegramLocaleProvider preference="ru"><StickerPackLibrary onChanged={() => {}} actions={{
    installed: async () => [{ id: "5", title: "Котики" }], archived: async () => ({ packs: [], next: null }), change: async () => "saved" }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Управление наборами стикеров" }));
  fireEvent.click(await screen.findByRole("button", { name: "Архивировать Котики" }));
  expect(await screen.findByText("Набор стикеров перенесён в архив.")).toBeTruthy();
});

test("writes the whole irreversible question around the name", () => {
  const ru = makeTelegramTranslator("ru");
  expect(`${ru("Clear all messages in the channel conversation with ")}Анна${ru("? This cannot be undone.")}`)
    .toBe("Удалить все сообщения в переписке канала: Анна? Это нельзя отменить.");
  expect(`${ru("Delete ")}Подарки${ru("? Its gifts will stay on the profile.")}`).toBe("Удалить Подарки? Его подарки останутся в профиле.");
});
