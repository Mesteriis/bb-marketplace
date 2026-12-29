// @vitest-environment jsdom
// Подписи и статусы, которые выводились по-английски: опрос, меню вложений, экспорт, пересылка, код статьи, предпросмотр, быстрые ответы.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { readInstantView } from "../src/adapters/bb/instant-view.ts";
import { schemas } from "../src/core/contract.ts";
import { ChatExport } from "../src/ui/chat-export.tsx";
import { ChatPreview } from "../src/ui/chat-preview.tsx";
import { ComposerActionMenu } from "../src/ui/composer-actions.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { InstantViewButton, InstantViewLoader } from "../src/ui/instant-view.tsx";
import { MessageContent } from "../src/ui/message-content.tsx";
import { PollComposer } from "../src/ui/poll-composer.tsx";
import { QuickReplySettings } from "../src/ui/quick-replies.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const ru = makeTelegramTranslator("ru");

test("names the chat export block", () => {
  russian(<ChatExport save={async () => true} />);
  expect(screen.getByText("Экспорт истории чата")).toBeTruthy();
});

test("names the topic attachment inputs", () => {
  russian(<ComposerActionMenu allowed={{ photo: true, video: true, document: true }} disabled={false} topic pickFiles={() => {}} pickFile={() => {}} />);
  for (const name of ["Выбрать фото для темы", "Выбрать видео для темы", "Выбрать документ для темы"]) expect(screen.getByLabelText(name)).toBeTruthy();
});

test("names the poll fields and explains a wrong answer file", () => {
  russian(<PollComposer saveToShortcut={vi.fn()} uploadToShortcut={vi.fn()} cancelShortcut={() => {}} />);
  const open = screen.queryByRole("button", { name: "Создать опрос" });
  if (open) fireEvent.click(open);
  for (const name of ["Место к вопросу", "Место к ответу 1", "Фото к вопросу", "Фото к ответу 2", "Файл к вопросу", "Live-фотография к ответу 1"]) {
    expect(screen.getByText(name, { selector: "legend" })).toBeTruthy();
  }
  const fields = screen.getByText("Файл к ответу 1", { selector: "legend" }).closest("fieldset")!;
  fireEvent.change(fields.querySelector('input[type="file"]')!, { target: { files: [new File(["x"], "note.txt")] } });
  expect(screen.getByRole("alert").textContent).toBe("Для этого ответа выберите MP4, MOV или GIF.");
});

test("reports a partly done forward with two whole sentences", async () => {
  const recipient = { id: "43", name: "Fixture receiver", subtitle: "Direct message", initials: "F", color: "#246dbd", messages: [] };
  russian(<MessageContent chatId="-42" message={{ id: "9", text: "Fixture message", author: "Fixture", time: "" }}
    forwardActions={{ forwardOptions: async () => true, forwardMessage: async () => "forwardRefusedAfterComment" as const, searchRecipients: async () => [], recipients: [recipient] }} />);
  fireEvent.click(screen.getByRole("button", { name: ru("Forward message") }));
  fireEvent.change(await screen.findByRole("textbox", { name: ru("Comment (optional)") }), { target: { value: "c" } });
  fireEvent.change(screen.getByRole("combobox", { name: ru("Forward to") }), { target: { value: "43" } });
  fireEvent.click(screen.getByRole("button", { name: ru("Forward with comment") }));
  expect(await screen.findByText("Комментарий отправлен. Telegram отклонил пересылку.")).toBeTruthy();
});

test("names the copy buttons of article code and tables", async () => {
  const plain = (text: string) => ({ "@type": "richTextPlain", text });
  const url = "https://example.com/layout";
  const article = schemas.instantView.output.parse(readInstantView({ "@type": "webPageInstantView", is_full: true, blocks: [
    { "@type": "pageBlockPreformatted", language: "js", text: { "@type": "richTextSpoiler", text: plain("const a = 1;") } },
    { "@type": "pageBlockTable", caption: plain("Report"), cells: [[{ "@type": "pageBlockTableCell", text: plain("Fixture cell") }]] },
  ] }, url));
  const prototype = HTMLDialogElement.prototype;
  Object.defineProperty(prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  russian(<InstantViewLoader.Provider value={async () => article}><InstantViewButton url={url} /></InstantViewLoader.Provider>);
  fireEvent.click(screen.getByRole("button", { name: ru("Instant View") }));
  const code = await screen.findByRole("button", { name: "Копировать код" });
  expect(code.getAttribute("title")).toBe("Чтобы скопировать код, откройте все скрытые фрагменты.");
  expect(screen.getByRole("button", { name: "Копировать таблицу" })).toBeTruthy();
});

test.each([["photo", "Фото для однократного просмотра"], ["video", "Видео для однократного просмотра"]] as const)("names a one-view %s in the chat preview", async (oneView, expected) => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  russian(<ChatPreview chat={{ id: "-42", name: "Fixture" } as never} close={() => {}} open={() => {}}
    load={async () => ({ messages: [{ id: "1", text: "", author: "Fixture", time: "", oneView }] }) as never} />);
  expect(await screen.findByText(expected)).toBeTruthy();
});

test("names the media kind of a saved quick reply message", async () => {
  russian(<QuickReplySettings load={async () => [{ id: 7, name: "hello", messageCount: 1 }]} loadMessages={async () => [{ id: "1", mediaLabel: "Voice Note", text: "" }] as never}
    rename={vi.fn()} addText={vi.fn()} addDocument={vi.fn()} remove={vi.fn()} reorder={vi.fn()} editText={vi.fn()} removeMessage={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить быстрые ответы" }));
  fireEvent.click(await screen.findByRole("button", { name: /Показать сообщения/u }));
  expect(await screen.findByText("Голосовое сообщение", { selector: "small" })).toBeTruthy();
});

test("says what was copied without a broken word form", () => {
  expect(ru("Copied.")).toBe("Скопировано.");
});
