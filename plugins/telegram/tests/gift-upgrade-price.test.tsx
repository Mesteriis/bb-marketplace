// @vitest-environment jsdom
// Доплата за улучшение подарка: цена и число — одной фразой на обоих языках.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";

afterEach(cleanup);

test.each([
  ["en", ["Gifts", "Browse gift catalog", "Check availability for Fixture gift"], 20, "Pay 20 Stars for the gift upgrade"],
  ["ru", ["Подарки", "Открыть каталог подарков", "Проверить наличие Fixture gift"], 1, "Доплатить 1 звезду за улучшение подарка"],
  ["ru", ["Подарки", "Открыть каталог подарков", "Проверить наличие Fixture gift"], 2, "Доплатить 2 звезды за улучшение подарка"],
  ["ru", ["Подарки", "Открыть каталог подарков", "Проверить наличие Fixture gift"], 20, "Доплатить 20 звёзд за улучшение подарка"],
] as const)("offers the gift upgrade in one phrase (%s)", async (language, [gifts, catalog, check], upgradeStars, text) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" recipient="Fixture recipient" actions={{
    catalog: async () => [{ id: "13", title: "Fixture gift", stars: 100, premiumOnly: false }],
    quote: async () => ({ state: "available" as const, stars: 120, upgradeStars, textLimit: 40, confirmation: "8f04bc37-1ea2-442a-85af-184b82bc9017" }),
    send: vi.fn(), collections: async () => [], load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(screen.getByRole("button", { name: catalog }));
  fireEvent.click(await screen.findByRole("button", { name: check }));
  expect(await screen.findByRole("checkbox", { name: text })).toBeTruthy();
});
