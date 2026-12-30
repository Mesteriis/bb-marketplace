// @vitest-environment jsdom
// Подписи Telegram для бизнеса с названием или номером — одна фраза, а не склейка из кусков.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { BusinessChatLinksSettings } from "../src/ui/business-chat-links.tsx";
import { BusinessHoursSettings } from "../src/ui/business-hours.tsx";
import { SelectedPrivateChats } from "../src/ui/business-recipients.tsx";

afterEach(cleanup);

test.each([["en", "Load links", "Delete link", "Delete the link Order?"],
  ["ru", "Загрузить ссылки", "Удалить ссылку", "Удалить ссылку Order?"]] as const)(
  "asks about deleting a link in one phrase (%s)", async (language, load, remove, question) => {
  render(<TelegramLocaleProvider preference={language}><BusinessChatLinksSettings change={vi.fn()} read={async () => ({ canEdit: true,
    links: [{ url: "https://t.me/m/fixture", title: "Order", views: 0, message: { text: "" }, revision: "a".repeat(64) }] }) as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: load }));
  fireEvent.click(await screen.findByRole("button", { name: remove }));
  expect(screen.getByText(question).tagName).toBe("P");
});

test.each([["en", "Find chats", "Select Anna", "Remove Boris from the list"], ["ru", "Найти чаты", "Выбрать Anna", "Убрать Boris из списка"]] as const)(
  "names the recipient buttons in one phrase (%s)", async (language, find, select, remove) => {
  const view = render(<TelegramLocaleProvider preference={language}><SelectedPrivateChats selected={["2"]} known={[{ id: "2", name: "Boris" }]}
    find={async () => [{ id: "1", name: "Anna" }]} change={vi.fn()} /></TelegramLocaleProvider>);
  fireEvent.change(view.container.querySelector("input[type=search]")!, { target: { value: "an" } });
  fireEvent.click(screen.getByRole("button", { name: find }));
  expect(await screen.findByRole("button", { name: select })).toBeTruthy();
  expect(screen.getByRole("button", { name: remove })).toBeTruthy();
});

test.each([["en", "Load hours", "Opening period 1", "Remove period 1"], ["ru", "Загрузить часы", "Период открытия 1", "Убрать период 1"]] as const)(
  "numbers the opening periods in one phrase (%s)", async (language, load, legend, remove) => {
  render(<TelegramLocaleProvider preference={language}><BusinessHoursSettings save={vi.fn()} read={async () => ({ revision: "a".repeat(64),
    zones: [{ id: "UTC", name: "UTC" }], hours: { zone: "UTC", intervals: [{ startMinute: 540, endMinute: 1020 }] } }) as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: load }));
  expect((await screen.findByText(legend)).tagName).toBe("LEGEND");
  expect(screen.getByText(remove).tagName).toBe("BUTTON");
});
