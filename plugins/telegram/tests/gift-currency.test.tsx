// @vitest-environment jsdom
// Одна валюта (gram_cent_count, сотые доли) называется одним словом — Gram — в покупке и в объявлении, на обоих языках.
// Число форматируется по локали системы (здесь en), а не по языку интерфейса.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";

afterEach(cleanup);
const none = { collections: async () => [] };

test.each([
  ["en", "Gifts", "Browse gift catalog", "Browse resale listings", "Review purchase with Gram", "Confirm resale purchase", "Send Cake to Anna for 1.25 Gram?"],
  ["ru", "Подарки", "Открыть каталог подарков", "Посмотреть подарки на перепродаже", "Проверить покупку за Gram", "Купить", "Отправить Cake — получатель: Anna — цена: 1.25 Gram?"],
] as const)("names Gram when buying a listing (%s)", async (language, gifts, catalog, browse, review, group, question) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" recipient="Anna" actions={{ ...none,
    catalog: async () => [{ id: "13", title: "Cake", stars: 100, premiumOnly: false, resale: { count: 1 } }],
    resale: async () => ({ total: 1, next: null, gifts: [{ slug: "Cake-7", title: "Cake", number: 7, gramCents: 125, owned: false }] }),
    reviewResale: async () => "c", confirmResale: async () => "sent" as const, load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(screen.getByRole("button", { name: catalog }));
  fireEvent.click(await screen.findByRole("button", { name: browse }));
  fireEvent.click(await screen.findByRole("button", { name: review }));
  const dialog = await screen.findByRole("group", { name: group });
  expect(dialog.querySelector("p")?.textContent).toBe(question);
  expect(document.body.textContent).not.toMatch(/\bTON\b/);
});

test.each([
  ["en", "Gifts", "Manage gift resale", "Listed at 1.25 Gram."],
  ["ru", "Подарки", "Управление перепродажей подарка", "Цена: 1.25 Gram."],
] as const)("names Gram for the own listing (%s)", async (language, gifts, manage, listed) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" actions={{ ...none,
    reviewListing: async () => null, confirmListing: async () => "changed" as const,
    load: async () => ({ canManage: true, total: 1, next: null, gifts: [{ title: "Cake", receivedId: "g", visible: true, pinned: false, resaleListing: { current: { currency: "gram" as const, amount: 125 } } }] }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(await screen.findByRole("button", { name: manage }));
  expect(screen.getByText((_text, element) => element?.tagName === "P" && element.textContent === listed)).toBeTruthy();
  expect(screen.getByRole("option", { name: "Gram" })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/\bTON\b/);
});
