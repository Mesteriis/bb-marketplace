// @vitest-environment jsdom
// Диалоги, где тратятся звёзды: вопрос целой фразой с получателем и суммой, кнопки называют действие.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";

afterEach(cleanup);

test("asks before sending a catalog gift with the whole price, then sends exactly once", async () => {
  const send = vi.fn(async () => "sent" as const);
  render(<TelegramLocaleProvider preference="ru"><ProfileGifts id="42" recipient="Анна" actions={{ send, collections: async () => [],
    catalog: async () => [{ id: "13", title: "Торт", stars: 25, premiumOnly: false }],
    quote: async () => ({ state: "available" as const, stars: 25, upgradeStars: 100, textLimit: 100, confirmation: "c" }),
    load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Подарки" }));
  fireEvent.click(screen.getByRole("button", { name: "Открыть каталог подарков" }));
  fireEvent.click(await screen.findByRole("button", { name: "Проверить наличие Торт" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Доплатить 100 звёзд за улучшение подарка" }));
  fireEvent.click(screen.getByRole("button", { name: "Проверить перед отправкой" }));
  const dialog = screen.getByRole("group", { name: "Подтверждение подарка" });
  expect(dialog.querySelector("p")?.textContent).toBe("Отправить Торт — получатель: Анна — цена: 125 звёзд?");
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Отправить подарок" }));
  expect(send).toHaveBeenCalledTimes(1);
});

test("asks before transferring a gift with the fee, and can go back without transferring", async () => {
  const confirmTransfer = vi.fn(async () => "transferred" as const);
  render(<TelegramLocaleProvider preference="ru"><ProfileGifts id="42" actions={{ confirmTransfer, collections: async () => [],
    transferRecipients: async () => [{ id: "43", name: "Анна", subtitle: "Личный чат" }],
    reviewTransfer: async () => ({ name: "Анна", stars: 21, confirmation: "q" }),
    load: async () => ({ canManage: true, total: 1, next: null, gifts: [{ title: "Мишка", receivedId: "gift", visible: true, pinned: false, transferable: true }] }) }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Подарки" }));
  fireEvent.click(await screen.findByRole("button", { name: "Проверить передачу подарка" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Найти получателей" }), { target: { value: "Анна" } });
  fireEvent.click(screen.getByRole("button", { name: "Найти получателей" }));
  fireEvent.click(await screen.findByRole("button", { name: /Анна · Личный чат/ }));
  const question = await screen.findByText((_text, element) => element?.tagName === "P" && element.textContent === "Передать Мишка — получатель: Анна? Будет списано звёзд: 21.");
  expect(question).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Выбрать другого получателя" }));
  expect(confirmTransfer).not.toHaveBeenCalled();
});

test.each([[1, "Остался 1 подарок"], [3, "Осталось 3 подарка"], [25, "Осталось 25 подарков"]])(
  "counts the gifts left in an auction: %s", async (remaining, expected) => {
    render(<TelegramLocaleProvider preference="ru"><ProfileGifts id="42" actions={{ collections: async () => [],
      catalog: async () => [{ id: "13", title: "Торт", stars: 0, auctionId: "a", premiumOnly: false }],
      auction: async () => ({ state: "active" as const, canBid: false, startsAt: 1700000000, endsAt: 1900000000, remaining }),
      load: async () => ({ total: 0, gifts: [], next: null }) }} /></TelegramLocaleProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Подарки" }));
    fireEvent.click(screen.getByRole("button", { name: "Открыть каталог подарков" }));
    fireEvent.click(await screen.findByRole("button", { name: "Посмотреть аукцион" }));
    expect(await screen.findByText(expected)).toBeTruthy();
  });
