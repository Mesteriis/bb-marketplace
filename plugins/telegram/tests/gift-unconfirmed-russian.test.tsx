// @vitest-environment jsdom
// «Не подтверждено» после траты звёзд или смены владельца: совет проверить баланс и подарок перед повтором, на обоих языках.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";
import ru from "../src/ui/i18n/ru.json";

afterEach(cleanup);
const confirmation = "8f04bc37-1ea2-442a-85af-184b82bc9017";

test.each([
  ["en", "Gifts", "Browse gift catalog", "Check availability for Cake", "Review gift send", "Confirm gift send",
    "Telegram did not confirm delivery. Check your Stars balance and the gift before retrying."],
  ["ru", "Подарки", "Открыть каталог подарков", "Проверить наличие Cake", "Проверить перед отправкой", "Отправить подарок",
    "Telegram не подтвердил доставку. Перед повтором проверьте баланс звёзд и состояние подарка."],
] as const)("advises checking the balance after an unconfirmed gift send (%s)", async (language, gifts, catalog, check, review, send, text) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" recipient="Anna" actions={{ collections: async () => [],
    catalog: async () => [{ id: "13", title: "Cake", stars: 100, premiumOnly: false }],
    quote: async () => ({ state: "available" as const, stars: 100, confirmation }), send: async () => "unknown" as const,
    load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(screen.getByRole("button", { name: catalog }));
  fireEvent.click(await screen.findByRole("button", { name: check }));
  fireEvent.click(await screen.findByRole("button", { name: review }));
  fireEvent.click(screen.getByRole("button", { name: send }));
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each([
  ["en", "Gifts", "Review gift transfer", "Find gift recipients", "Find recipients", "Confirm gift transfer",
    "Could not confirm the transfer. Check your Stars balance and the gift before retrying."],
  ["ru", "Подарки", "Проверить передачу подарка", "Найти получателей", "Найти получателей", "Передать подарок",
    "Не удалось подтвердить передачу. Перед повтором проверьте баланс звёзд и состояние подарка."],
] as const)("advises checking the balance after an unconfirmed gift transfer (%s)", async (language, gifts, review, field, find, send, text) => {
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" actions={{ collections: async () => [],
    transferRecipients: async () => [{ id: "43", name: "Anna", subtitle: "" }],
    reviewTransfer: async () => ({ name: "Anna", stars: 25, confirmation }), confirmTransfer: async () => "unknown" as const,
    load: async () => ({ canManage: true, total: 1, next: null,
      gifts: [{ title: "Cake", receivedId: "g", visible: true, pinned: false, transferable: true }] }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(await screen.findByRole("button", { name: review }));
  fireEvent.change(screen.getByRole("textbox", { name: field }), { target: { value: "Anna" } });
  fireEvent.click(screen.getByRole("button", { name: find }));
  fireEvent.click(await screen.findByRole("button", { name: /Anna/ }));
  fireEvent.click(await screen.findByRole("button", { name: send }));
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each([
  ["en", "Gifts", "Browse gift catalog", "View auction", "Bid amount in Stars", "Review bid", "Confirm auction bid",
    "Telegram did not confirm the bid. Check your Stars balance and the auction before retrying."],
  ["ru", "Подарки", "Открыть каталог подарков", "@view", "@amount", "@review", "@confirm",
    "Telegram не подтвердил ставку. Перед повтором проверьте баланс звёзд и аукцион."],
] as const)("points at the auction after an unconfirmed bid (%s)", async (language, gifts, catalog, view, amount, review, confirm, text) => {
  const t = (key: string, english: string) => key.startsWith("@") ? (ru as Record<string, string>)[english]! : key;
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" recipient="Anna" actions={{ collections: async () => [],
    catalog: async () => [{ id: "13", title: "Cake", stars: 0, auctionId: "a", premiumOnly: false }],
    auction: async () => ({ state: "active" as const, startsAt: 1700000000, endsAt: 1800000000, minBid: 500, round: 2, canBid: true }),
    reviewBid: async () => "c", confirmBid: async () => "unknown" as const,
    load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(screen.getByRole("button", { name: catalog }));
  fireEvent.click(await screen.findByRole("button", { name: t(view, "View auction") }));
  fireEvent.change(await screen.findByLabelText(t(amount, "Bid amount in Stars")), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: t(review, "Review bid") }));
  fireEvent.click(await screen.findByRole("button", { name: t(confirm, "Confirm auction bid") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each([
  ["en", "Gifts", "Browse gift catalog", "Check availability for Cake", "Repeat gift send", "Don't send", "Send another one"],
  ["ru", "Подарки", "Открыть каталог подарков", "Проверить наличие Cake", "Повторная отправка подарка", "Не отправлять", "Отправить ещё один"],
] as const)("says when this gift was already sent (%s)", async (language, gifts, catalog, check, group, keep, again) => {
  const sentAt = Date.UTC(2026, 11, 29, 12, 30);
  const when = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(sentAt);
  const text = language === "en" ? `This gift was already sent to this recipient on ${when}. Send another one?`
    : `Этот подарок этому получателю уже отправлен ${when}. Отправить ещё один?`;
  const send = vi.fn(async () => "unavailable" as const);
  render(<TelegramLocaleProvider preference={language}><ProfileGifts id="42" recipient="Anna" actions={{ collections: async () => [],
    catalog: async () => [{ id: "13", title: "Cake", stars: 100, premiumOnly: false }],
    quote: async () => ({ state: "available" as const, stars: 100, confirmation, sentAt }), send,
    load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: gifts }));
  fireEvent.click(screen.getByRole("button", { name: catalog }));
  fireEvent.click(await screen.findByRole("button", { name: check }));
  const dialog = await screen.findByRole("group", { name: group });
  expect(screen.getByRole("alert").textContent).toBe(text);
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: keep }));
  fireEvent.click(within(dialog).getByRole("button", { name: again }));
  expect(send).toHaveBeenCalledExactlyOnceWith("42", "13", confirmation, { text: "", upgrade: false }, expect.any(String), true);
});
