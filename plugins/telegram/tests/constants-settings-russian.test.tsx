// @vitest-environment jsdom
// Подписи из констант в настройках и профиле выводились по-английски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { BusinessHoursSettings } from "../src/ui/business-hours.tsx";
import { BusinessRecipientEditor } from "../src/ui/business-recipients.tsx";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { CollectibleGiftDialog } from "../src/ui/profile-gifts.tsx";
import { StickerPackLibrary } from "../src/ui/sticker-pack-library.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test("names the days of the Business hours in Russian", async () => {
  russian(<BusinessHoursSettings read={async () => ({ hours: null, revision: "a".repeat(64), zones: [{ id: "Europe/Madrid", name: "Madrid" }] })} save={async () => "saved"} />);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить часы" }));
  fireEvent.click(await screen.findByRole("button", { name: "Добавить период открытия" }));
  const day = document.querySelector('option[value="0"]')!.parentElement!;
  expect(Array.from(day.children, (option) => option.textContent).slice(0, 7))
    .toEqual(["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"]);
});

test("names the recipient categories and the chat search in Russian", () => {
  russian(<BusinessRecipientEditor label="Получатели" recipients={{ chats: [], existing: false, newChats: false, contacts: false, nonContacts: false, exclude: false }}
    knownChats={[]} findRecipients={async () => []} setRecipients={() => {}} />);
  for (const name of ["Уже открытые личные чаты", "Новые личные чаты", "Контакты", "Не из контактов", "Найти личный чат"]) expect(screen.getByLabelText(name)).toBeTruthy();
});

test("names collectible attributes and rarity in Russian", () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  russian(<CollectibleGiftDialog close={() => {}} gift={{ title: "Подарок", slug: "Gift-1", details: {
    model: { name: "Лис", rarity: "uncommon" }, symbol: { name: "Звезда", rarity: "rare" }, backdrop: { name: "Ночь", rarity: "legendary" } } } as never} />);
  expect(Array.from(document.querySelectorAll("dt, dd"), (node) => node.textContent))
    .toEqual(["Модель", "Лис · Необычный", "Символ", "Звезда · Редкий", "Фон", "Ночь · Легендарный"]);
});

test.each([
  [false, "Управление наборами стикеров"],
  [true, "Управление наборами эмодзи"],
])("names the pack management region in Russian (emoji %s)", async (emoji, name) => {
  russian(<StickerPackLibrary emoji={emoji} onChanged={() => {}} actions={{ installed: async () => [], archived: async () => ({ packs: [], next: null }), change: async () => "unavailable" }} />);
  fireEvent.click(screen.getByRole("button", { name }));
  expect(await screen.findByRole("region", { name })).toBeTruthy();
});
