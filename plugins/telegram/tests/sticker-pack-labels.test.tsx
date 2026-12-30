// @vitest-environment jsdom
// Кнопки набора: ссылка копируется одной фразой, а действие архива не читается как раздел.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { StickerPackLibrary } from "../src/ui/sticker-pack-library.tsx";
import { StickerPackPreview } from "../src/ui/sticker-pack-preview.tsx";

afterEach(cleanup);

test.each([["en", false, "Copy sticker pack link"], ["en", true, "Copy emoji pack link"],
  ["ru", false, "Копировать ссылку на набор стикеров"], ["ru", true, "Копировать ссылку на набор эмодзи"]] as const)(
  "names the copy button in one phrase (%s, emoji %s)", (language, emoji, text) => {
  render(<TelegramLocaleProvider preference={language}><StickerPackPreview load={vi.fn()}
    initial={{ id: "1", title: "Fixture", ...(emoji && { emoji: true as const }), link: "https://t.me/addstickers/fixture", choices: [], next: null, installed: true }} /></TelegramLocaleProvider>);
  // The accessible name comes from the link's label; the visible text is the one phrase.
  expect(screen.getByText(text).tagName).toBe("BUTTON");
});

test.each([["en", "Manage sticker packs", "Move to archive"], ["ru", "Управление наборами стикеров", "В архив"]] as const)(
  "names the archive action as an action (%s)", async (language, open, text) => {
  render(<TelegramLocaleProvider preference={language}><StickerPackLibrary onChanged={() => {}} actions={{
    installed: async () => [{ id: "1", title: "Fixture" }], archived: async () => ({ packs: [], next: null }), change: async () => "saved" }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: open }));
  expect((await screen.findByText(text)).tagName).toBe("BUTTON");
});
