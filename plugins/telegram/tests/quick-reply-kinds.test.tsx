// @vitest-environment jsdom
// Вид вложения в подписях быстрого ответа называется на языке интерфейса.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { QuickReplySettings } from "../src/ui/quick-replies.tsx";

afterEach(cleanup);

test("names the attachment kind in Russian in the labels and the upload failure", async () => {
  const tr = makeTelegramTranslator("ru");
  render(<TelegramLocaleProvider preference="ru"><QuickReplySettings load={async () => []} loadMessages={vi.fn()} rename={vi.fn()} addText={vi.fn()}
    addDocument={vi.fn(async () => ({ state: "failed" as const })) as never} remove={vi.fn()} reorder={vi.fn()} editText={vi.fn()} removeMessage={vi.fn()} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: tr("Load quick replies") }));
  fireEvent.click(await screen.findByRole("button", { name: tr("New quick reply") }));
  fireEvent.change(screen.getByRole("textbox", { name: tr("New shortcut name") }), { target: { value: "sample" } });
  fireEvent.change(screen.getByLabelText(tr("Shortcut document")), { target: { files: [new File(["fixture"], "sample.txt", { type: "text/plain" })] } });
  expect(screen.getByRole("textbox", { name: "Документ: подпись" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: tr("Save message") }));
  expect(await screen.findByText("Не удалось загрузить в Telegram: документ.")).toBeTruthy();
});

test("asks in Russian before deleting a whole quick reply", async () => {
  render(<TelegramLocaleProvider preference="ru"><QuickReplySettings load={async () => [{ id: 7, name: "hello", messageCount: 3 }]} loadMessages={vi.fn()} rename={vi.fn()}
    addText={vi.fn()} addDocument={vi.fn()} remove={vi.fn()} reorder={vi.fn()} editText={vi.fn()} removeMessage={vi.fn()} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить быстрые ответы" }));
  fireEvent.click(await screen.findByRole("button", { name: "Удалить /hello" }));
  expect(screen.getByRole("group", { name: "Удалить /hello" }).querySelector("p")?.textContent)
    .toBe("Удалить /hello — всего 3 сообщения — из быстрых ответов?");
});
