// @vitest-environment jsdom
// Автор своего сообщения называется «Вы»; признак — исходящее, а не текст имени: собеседник по имени «You» остаётся «You».
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { ownReplyHeading } from "../src/ui/author-name.ts";
import { MessageAuthor } from "../src/ui/avatar.tsx";
import { ChatPreview } from "../src/ui/chat-preview.tsx";
import { ConversationSearch } from "../src/ui/conversation-search.tsx";
import { PlaybackHistoryProvider } from "../src/ui/media-player.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const own = { id: "1", text: "a", author: "You", time: "", outgoing: true };
const namesake = { id: "2", text: "b", author: "You", time: "" };

test("names the author of an own message in the history", () => {
  russian(<MessageAuthor message={own} search={() => {}} />);
  expect(screen.getByRole("button", { name: "Искать сообщения автора: Вы" }).textContent).toContain("Вы");
});

test("keeps the name of somebody called You", () => {
  russian(<MessageAuthor message={namesake} />);
  expect(screen.getByText("You", { selector: "bdi" })).toBeTruthy();
  expect(screen.queryByText("Вы")).toBeNull();
});

test("tells them apart in the chat preview", async () => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  russian(<ChatPreview chat={{ id: "-42", name: "Fixture" } as never} close={() => {}} open={() => {}} load={async () => ({ messages: [own, namesake] }) as never} />);
  await screen.findByText("Вы", { selector: "bdi" });
  expect(screen.getByText("You", { selector: "bdi" })).toBeTruthy();
});

test("answers an own message with a whole phrase, without a name", () => {
  const tr = makeTelegramTranslator("ru");
  expect([ownReplyHeading(false, tr), ownReplyHeading(true, tr)]).toEqual(["Ответ на ваше сообщение", "Ответ на ваше сообщение в другом чате"]);
});

test("names the chosen author of a search in the nominative", async () => {
  russian(<ConversationSearch chatId="41" initialAuthor={{ sender: { id: "7", kind: "user" }, name: "Вы" }} search={async () => ({ before: null, messages: [] })} close={() => {}} />);
  expect((await screen.findByRole("button", { name: "Сбросить автора" })).closest("p")?.textContent).toBe("Автор: Вы Сбросить автора");
});

test.each([[true, "Открыть расшифровку вашего сообщения"], [false, "Открыть расшифровку сообщения от You"]])("names the note button, own: %s", async (outgoing, expected) => {
  const note = { id: "42", time: "12:00", timestamp: 1795176000, text: "", author: "You", outgoing, voiceNote: true as const,
    document: { name: "synthetic.ogg", downloadable: true, playbackMime: "audio/ogg" as const, durationSeconds: 45, waveform: [1, 10, 15] } };
  russian(<PlaybackHistoryProvider><ConversationSearch chatId="41" initialFilter="voiceVideoNotes" sharedLibrary={{ voiceVideoNotes: 1 }}
    search={async () => ({ before: null, messages: [note] })} loadMedia={async () => new Blob()} transcribeVoice={async () => ({ text: "a", segments: [] })} close={() => {}} /></PlaybackHistoryProvider>);
  expect(await screen.findByRole("button", { name: expected })).toBeTruthy();
});
