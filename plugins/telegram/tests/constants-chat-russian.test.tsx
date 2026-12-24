// @vitest-environment jsdom
// Переписка: подписи, собранные из констант и слов по отдельности, — целыми русскими фразами.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { ChatReport } from "../src/ui/chat-report.tsx";
import { CopyTelegramLink } from "../src/ui/copy-telegram-link.tsx";
import { DocumentButton } from "../src/ui/document-button.tsx";
import { makeTelegramPlural, makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { LinkedManagedBotDialog } from "../src/ui/managed-bot-creation.tsx";
import { MessageEmojiStatusTarget } from "../src/ui/message-emoji-status.tsx";
import { PrivateCallBanner } from "../src/ui/private-call.tsx";
import { SharedContactCard } from "../src/ui/shared-contact.tsx";
import { ProfileStories } from "../src/ui/stories.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test.each([
  ["message", "Скопировать ссылку на сообщение"],
  ["topic", "Скопировать ссылку на тему"],
  ["story", "Скопировать ссылку на историю"],
  ["story album", "Скопировать ссылку на альбом историй"],
  ["playback position", "Скопировать ссылку на этот момент"],
] as const)("names copying the %s link as a whole phrase", (kind, name) => {
  russian(<CopyTelegramLink chatId="-42" messageId="1" kind={kind} load={async () => null} />);
  expect(screen.getByRole("button", { name })).toBeTruthy();
});

test.each([
  ["poll option", "Скопировать ссылку на вариант ответа"],
  ["album", "Скопировать ссылку на альбом"],
  ["checklist task", "Скопировать ссылку на задачу"],
] as const)("names copying the %s link as a whole phrase", (kind, name) => {
  russian(<CopyTelegramLink chatId="-42" messageId="1" target={{ kind, id: 1 } as never} load={async () => null} />);
  expect(screen.getByRole("button", { name })).toBeTruthy();
});

test("names a document download and its size in Russian", () => {
  russian(<DocumentButton document={{ name: "a.pdf", sizeBytes: 1536 } as never} save={async () => true} />);
  expect(screen.getByRole("button", { name: "Скачать a.pdf" }).textContent).toContain("1,5 КиБ");
});

test.each([[1, "Пожаловаться на 1 выбранное сообщение в Дача"], [3, "Пожаловаться на 3 выбранных сообщения в Дача"], [5, "Пожаловаться на 5 выбранных сообщений в Дача"]])(
  "counts %i reported messages", (count, start) => {
    russian(<ChatReport id="-42" name="Дача" messageIds={Array.from({ length: count }, (_, index) => String(index + 1))} actions={{ report: async () => ({ state: "unavailable" }) }} />);
    expect(screen.getByRole("form").querySelector("p")?.textContent).toBe(`${start} модераторам Telegram`);
  });

test("counts queued attachments in both languages", () => {
  const ru = makeTelegramPlural("ru"), en = makeTelegramPlural("en");
  expect([1, 2, 5].map((count) => ru(count, "Queue {0} attachment", "Queue {0} attachments", [count])))
    .toEqual(["Поставить в загрузки 1 вложение", "Поставить в загрузки 2 вложения", "Поставить в загрузки 5 вложений"]);
  expect([1, 2].map((count) => en(count, "Queue {0} attachment", "Queue {0} attachments", [count]))).toEqual(["Queue 1 attachment", "Queue 2 attachments"]);
});

test("labels the emoji status target in Russian", () => {
  russian(<MessageEmojiStatusTarget emoji="1" label="⭐"><span>⭐</span></MessageEmojiStatusTarget>);
  expect(document.body.innerHTML).not.toContain("emoji status actions");
});

test("names a shared contact without a name", () => {
  russian(<SharedContactCard contact={{ firstName: "", lastName: "" } as never} chatId="-42" messageId="1" actionable={false} />);
  expect(screen.getByText("Контакт")).toBeTruthy();
});

test("names the phase of a call in Russian", () => {
  russian(<PrivateCallBanner call={{ name: "Анна", phase: "connecting", video: false } as never} act={async () => true} />);
  expect(screen.getByRole("status").textContent).toContain("Соединение…");
});

test.each([[false, "Истории профиля", "Показать истории профиля"], [true, "Мой архив историй", "Показать мой архив историй"]])(
  "names the story section (archive %s)", (archive, region, button) => {
    russian(<ProfileStories id="42" archive={archive} actions={{ profile: async () => ({ items: [], next: null }), ownArchive: async () => ({ items: [], next: null }) } as never} />);
    expect(screen.getByRole("region", { name: region })).toBeTruthy();
    expect(screen.getByRole("button", { name: button })).toBeTruthy();
  });

test("reports a created managed bot in Russian", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  russian(<LinkedManagedBotDialog review={{ bot: "Мастер", confirmation: "c", suggestedUsername: "demo_bot", suggestedName: "Demo" } as never} create={async () => "failed"} close={() => {}} />);
  fireEvent.submit(document.querySelector("form")!);
  expect((await screen.findByText(/управля|бот/i, { selector: '[role="status"]' })).textContent).toBe("Не удалось создать управляемого бота.");
});

test("has whole Russian phrases for the remaining conversation labels", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Original message unavailable"), ru("Earlier message"), ru("Close GIFs"), ru("Close stickers"), ru("Load live photo video"), ru("{0} emoji status actions", ["⭐"]), ru("{0} Open emoji pack", ["⭐"]),
    ru("Created @{0} with {1} as its managing bot.", ["demo_bot", "Мастер"]), ru("Downloading {0}", ["a.pdf"])])
    .toEqual(["Исходное сообщение недоступно", "Предыдущее сообщение", "Закрыть GIF", "Закрыть стикеры", "Загрузить видео Live-фотографии", "⭐: действия эмодзи-статуса", "⭐: открыть набор эмодзи",
      "Бот @demo_bot создан, управляющий бот — Мастер.", "Скачивается a.pdf"]);
});
