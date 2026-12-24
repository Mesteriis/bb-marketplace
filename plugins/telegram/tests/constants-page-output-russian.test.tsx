// @vitest-environment jsdom
// Статус страницы переводится там, где выводится.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

afterEach(cleanup);

test("shows the chat list error in Russian", () => {
  render(<TelegramLocaleProvider preference="ru"><TelegramPage live={{ chats: [], folders: [], list: "main", loading: false, error: "Could not load more chats. Try again.",
    liveRevision: 0, findChats: async () => [], loadHistory: async () => ({ messages: [], before: null }), sendText: async () => ({ state: "failed" }) } as never} /></TelegramLocaleProvider>);
  expect(screen.getByRole("alert").textContent).toBe("Не удалось загрузить ещё чаты. Повторите.");
});
