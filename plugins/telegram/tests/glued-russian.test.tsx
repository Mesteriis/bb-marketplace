// @vitest-environment jsdom
// Фразы, склеенные с подставляемым словом: по-русски и само слово.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MessageEdit } from "../src/ui/message-edit.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { StickerPackLibrary } from "../src/ui/sticker-pack-library.tsx";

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
