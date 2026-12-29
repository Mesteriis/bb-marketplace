// @vitest-environment jsdom
// Суммы и балансы пишутся по языку интерфейса, а не по локали системы и не всегда по-английски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { formatAmount, formatStarAmount } from "../src/ui/format-amount.ts";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { CollectibleGiftDialog, ProfileGifts } from "../src/ui/profile-gifts.tsx";
import { StarSubscriptions } from "../src/ui/star-subscriptions.tsx";

afterEach(cleanup);

test.each([
  [0, "0", "0"], [25, "25", "25"], [1.5, "1.5", "1,5"], [1000, "1,000", "1\u00a0000"], [1234567.5, "1,234,567.5", "1\u00a0234\u00a0567,5"],
])("writes %s in English and Russian", (value, english, russian) => {
  expect([formatAmount(value, "en"), formatAmount(value, "ru")]).toEqual([english, russian]);
});

test("keeps the rounding each screen already had", () => {
  expect([formatAmount(1.23456, "ru"), formatAmount(1.23456, "ru", 2), formatAmount(1.000000005, "ru", 9)]).toEqual(["1,235", "1,23", "1,000000005"]);
});

test.each([
  [{ stars: 0, nanostars: 0 }, "0", "0"], [{ stars: 1, nanostars: 5 }, "1.000000005", "1,000000005"],
  [{ stars: 12345, nanostars: 500000000 }, "12,345.5", "12\u00a0345,5"], [{ stars: 0, nanostars: -5 }, "-0.000000005", "-0,000000005"],
])("writes the balance %o with all its digits", (amount, english, russian) => {
  expect([formatStarAmount(amount, "en"), formatStarAmount(amount, "ru")]).toEqual([english, russian]);
});

test.each([["ru", "Показать подписки за звёзды", "Баланс: 12\u00a0345,5 звезды"], ["en", "Show Stars subscriptions", "Balance: 12,345.5 Stars"]] as const)(
  "shows the balance in the interface language (%s)", async (language, show, expected) => {
    render(<TelegramLocaleProvider preference={language}><StarSubscriptions load={async () => ({ balance: { stars: 12345, nanostars: 500000000 }, requiredStars: 0, next: "", subscriptions: [] })} edit={async () => "saved" as const} /></TelegramLocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: show }));
    expect(await screen.findByText((_text, element) => element?.tagName === "P" && element.textContent === expected)).toBeTruthy();
  });

test.each([
  ["ru", "Подарки", "Управление перепродажей подарка", "Цена: 1\u00a0234,5 Gram.", "Цена перепродажи", "1234,5"],
  ["en", "Gifts", "Manage gift resale", "Listed at 1,234.5 Gram.", "Resale price", "1234.5"],
] as const)("shows the listing price and prefills the input the same way (%s)", async (language, gifts, manage, listed, field, prefill) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" actions={{ collections: async () => [], reviewListing: async () => null, confirmListing: async () => "changed" as const,
    load: async () => ({ canManage: true, total: 1, next: null, gifts: [{ title: "Cake", receivedId: "g", visible: true, pinned: false, resaleListing: { current: { currency: "gram" as const, amount: 123450 } } }] }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(await screen.findByRole("button", { name: manage }));
  expect(screen.getByText((_text, element) => element?.tagName === "P" && element.textContent === listed)).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: field }).value).toBe(prefill);
});

test.each([["ru", "<0,1%", "0,5%"], ["en", "<0.1%", "0.5%"]] as const)("writes a rarity below a tenth of a percent like the other rarities (%s)", (language, tiny, half) => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  const { container } = render(<TelegramLocaleProvider preference={language}><CollectibleGiftDialog close={() => {}}
    gift={{ slug: "Cake-7", title: "Cake", details: { model: { name: "A", rarity: 0 }, symbol: { name: "B", rarity: 5 } } }} /></TelegramLocaleProvider>);
  expect(Array.from(container.querySelectorAll("dd"), (row) => row.textContent)).toEqual([`A · ${tiny}`, `B · ${half}`]);
});
