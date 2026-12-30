// @vitest-environment jsdom
// Кнопка переключения аккаунта — одна фраза с названием, а не склейка из куска и названия.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { TelegramAccounts } from "../src/ui/telegram-accounts.tsx";

afterEach(cleanup);

test.each([["en", "Telegram accounts", "Switch to Work"], ["ru", "Аккаунты Telegram", "Переключиться на Work"]] as const)(
  "names the account switch button in one phrase (%s)", async (language, summary, text) => {
  render(<TelegramLocaleProvider preference={language}><TelegramAccounts disabled={false} select={vi.fn()} rename={vi.fn()}
    load={async () => ({ selected: "1", accounts: [{ id: "1", label: "Home" }, { id: "2", label: "Work" }] })} /></TelegramLocaleProvider>);
  const details = screen.getByText(summary).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect((await screen.findByText(text)).tagName).toBe("BUTTON");
});
