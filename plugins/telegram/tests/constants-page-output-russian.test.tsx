// @vitest-environment jsdom
// Статус страницы переводится там, где выводится.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { InviteResult, TelegramPage } from "../src/ui/telegram-page.tsx";

afterEach(cleanup);

test("shows the chat list error in Russian", () => {
  render(<TelegramLocaleProvider preference="ru"><TelegramPage live={{ chats: [], folders: [], list: "main", loading: false, error: "Could not load more chats. Try again.",
    liveRevision: 0, findChats: async () => [], loadHistory: async () => ({ messages: [], before: null }), sendText: async () => ({ state: "failed" }) } as never} /></TelegramLocaleProvider>);
  expect(screen.getByRole("alert").textContent).toBe("Не удалось загрузить ещё чаты. Повторите.");
});

// Вид чата в приглашении приходит словом «Group»/«Channel» и стоял по-английски.
test.each([["Group", "Группа"], ["Channel", "Канал"]] as const)("names the %s of an invite in Russian", (kind, name) => {
  render(<TelegramLocaleProvider preference="ru"><InviteResult url="https://t.me/+fixture" invite={{ title: "Двор", kind, memberCount: 2, mode: "approval" } as never} join={async () => "requested"} /></TelegramLocaleProvider>);
  expect(screen.getByText("Двор").parentElement!.parentElement!.querySelector("p")!.textContent).toMatch(new RegExp(`^${name} · `));
});

// Вид приветствия без текста приходит из имени типа TDLib.
test("has a Russian name for every kind a welcome message without text can show", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Document", "Video", "Audio", "Animation", "Photo", "Voice Note", "Video Note", "Message"].filter((kind) => ru(kind) === kind)).toEqual([]);
});
