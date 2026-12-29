// @vitest-environment jsdom
// Вид результата встроенного бота приходит с сервера из имени типа TDLib и стоял по-английски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { InlineBotSearch } from "../src/ui/inline-bot-search.tsx";

afterEach(cleanup);

test("shows the kind of an inline bot result in Russian", async () => {
  render(<TelegramLocaleProvider preference="ru"><InlineBotSearch chatId="-42" username="demo_bot" query="кот" disabled={false} send={async () => ({ state: "failed" }) as never}
    search={async () => ({ results: [{ token: "00000000-0000-4000-8000-000000000000", title: "Кот", description: "", kind: "Voice Note" }], next: "" }) as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button"));
  expect((await screen.findByRole("list")).querySelector("small")!.textContent).toBe("Голосовое сообщение");
});

test("has a Russian name for every inline result kind", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Animation", "Article", "Audio", "Contact", "Document", "Game", "Location", "Photo", "Sticker", "Venue", "Video", "Voice Note", "Telegram bot"].map((key) => ru(key)))
    .toEqual(["Анимация", "Статья", "Аудио", "Контакт", "Документ", "Игра", "Геопозиция", "Фото", "Стикер", "Место", "Видео", "Голосовое сообщение", "Бот Telegram"]);
});
