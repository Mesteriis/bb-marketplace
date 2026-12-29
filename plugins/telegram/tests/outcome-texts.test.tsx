// @vitest-environment jsdom
// Две формы сообщения о неизвестном исходе: безвредное действие и действие с последствиями; отказ самого вызова говорит прямо,
// только если он не может значить «уже сделано» или «такую же операцию сейчас выполняет другой вызов».
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import ru from "../src/ui/i18n/ru.json";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ContactBirthdaySuggestion } from "../src/ui/contact-birthday-suggestion.tsx";
import { ContactEditor } from "../src/ui/contact-editor.tsx";
import { DownloadQueue } from "../src/ui/download-queue.tsx";
import { StarSubscriptions } from "../src/ui/star-subscriptions.tsx";
import { ChannelDirectMessages } from "../src/ui/channel-direct-messages.tsx";
import { MessageDeletion } from "../src/ui/message-deletion.tsx";
import { BatchMessageDeletion } from "../src/ui/batch-message-deletion.tsx";
import { ChatLeave } from "../src/ui/chat-leave.tsx";
import { BlockedSenders } from "../src/ui/blocked-senders.tsx";
import { TelegramDevices } from "../src/ui/telegram-devices.tsx";

afterEach(cleanup);
const lost = vi.fn().mockRejectedValue(new Error("Connection lost"));
const word = (language: "en" | "ru", key: string) => language === "en" ? key : (ru as Record<string, string>)[key]!;
const open = (summary: string) => {
  const details = screen.getByText(summary).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const outcomes = (unknown: [string, string], refused: [string, string], answer: unknown) => [
  ["en", "lost answer", lost, unknown[0]], ["ru", "lost answer", lost, unknown[1]],
  ["en", "refusal", async () => answer, refused[0]], ["ru", "refusal", async () => answer, refused[1]],
] as const;

test.each(outcomes(["Could not confirm. Check the chat before retrying.", "Не удалось подтвердить. Проверьте чат перед повтором."],
  ["Could not confirm. Check the chat before retrying.", "Не удалось подтвердить. Проверьте чат перед повтором."], "unavailable"))(
  "sending a birthday suggestion (%s, %s)", async (language, _, send, text) => {
  render(<TelegramLocaleProvider preference={language}><ContactBirthdaySuggestion id="42" userId="43" name="Anna" send={send as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByText(word(language, "Suggest a birthday")));
  fireEvent.change(screen.getByLabelText(word(language, "Day")), { target: { value: "4" } });
  fireEvent.change(screen.getByLabelText(word(language, "Month")), { target: { value: "5" } });
  fireEvent.submit(screen.getByLabelText(word(language, "Day")).closest("form")!);
  fireEvent.click(screen.getByRole("button", { name: word(language, "Send birthday suggestion") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each(outcomes(["Could not confirm. Check your contacts before retrying.", "Не удалось подтвердить. Проверьте список контактов перед повтором."],
  ["Could not confirm. Check your contacts before retrying.", "Не удалось подтвердить. Проверьте список контактов перед повтором."], false))(
  "removing a contact (%s, %s)", async (language, _, remove, text) => {
  render(<TelegramLocaleProvider preference={language}><ContactEditor chatId="42" actions={{
    load: async () => ({ id: "43", first: "Anna", last: "", saved: true, shared: false }) as never, save: async () => true, remove: remove as never }} /></TelegramLocaleProvider>);
  open(word(language, "Contact"));
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Remove contact") }));
  fireEvent.click(screen.getByRole("button", { name: word(language, "Confirm removal") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

const subscription = { id: "s", title: "Fixture", stars: 42, period: 2592000, expires: 1800000000, canceled: false, expiring: false, canceledByBot: false };
test.each(outcomes(["Could not confirm. Check your subscriptions before retrying.", "Не удалось подтвердить. Проверьте список подписок перед повтором."],
  ["Could not confirm. Check your subscriptions before retrying.", "Не удалось подтвердить. Проверьте список подписок перед повтором."], "unavailable"))(
  "changing a Stars subscription (%s, %s)", async (language, _, edit, text) => {
  render(<TelegramLocaleProvider preference={language}><StarSubscriptions edit={edit as never}
    load={async () => ({ subscriptions: [subscription], next: "" }) as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: word(language, "Show Stars subscriptions") }));
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Cancel renewal") }));
  fireEvent.click(screen.getByRole("button", { name: word(language, "Confirm cancel renewal") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each(outcomes(["Could not confirm.", "Не удалось подтвердить."],
  ["Not done: completed downloads were not cleared.", "Не выполнено: завершённые загрузки не очищены."], false))(
  "clearing the download list, a harmless action (%s, %s)", async (language, _, clearCompleted, text) => {
  render(<TelegramLocaleProvider preference={language}><DownloadQueue expanded actions={{
    load: async () => ({ entries: [], next: "", counts: { active: 0, paused: 0, completed: 1 } }) as never,
    change: async () => true, save: async () => true, clearCompleted: clearCompleted as never }} /></TelegramLocaleProvider>);
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Clear completed downloads") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

const contactCopy = { id: "43", first: "Anna", last: "", saved: true, shared: false };
test("reads the contact card again after a lost removal", async () => {
  let removed = false;
  render(<ContactEditor chatId="42" actions={{ load: async () => ({ ...contactCopy, saved: !removed }) as never, save: async () => true,
    remove: (async () => { removed = true; throw new Error("Connection lost"); }) as never }} />);
  open("Contact");
  fireEvent.click(await screen.findByRole("button", { name: "Remove contact" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm removal" }));
  // The card read again has no saved contact: that answer is the fact, and the advice goes away.
  await screen.findByText("Contact removed.");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Remove contact" })).toBeNull());
});

const session = { id: "2", current: false, application: "Fixture app", applicationVersion: "1", official: true, device: "Phone",
  platform: "iOS", systemVersion: "1", signedInAt: 1700000000, lastActiveAt: 1700000000, address: "", location: "", passwordPending: false };
test.each([["lost answer", lost], ["refusal", vi.fn().mockResolvedValue(false)]] as const)(
  "reads the device list again after an unconfirmed sign-out (%s)", async (_, terminate) => {
  const load = vi.fn().mockResolvedValueOnce([session]).mockResolvedValue([]);
  render(<TelegramDevices initialOpen load={load} terminate={terminate as never} />);
  fireEvent.click(await screen.findByRole("button", { name: /Terminate/ }));
  fireEvent.click(screen.getByRole("button", { name: /Confirm/ }));
  expect(await screen.findByText("Could not confirm. Check the device list before retrying.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("Fixture app", { exact: false })).toBeNull());
  expect(load).toHaveBeenCalledTimes(2);
});

// After "unknown" the list is read again: show what Telegram has, and keep the advice only while it shows no change.
test.each([["lost answer", lost], ["unknown", async () => "unknown"]] as const)(
  "shows that the renewal was canceled when the list read again says so (%s)", async (_, edit) => {
  let canceled = false;
  render(<StarSubscriptions edit={(async () => { canceled = true; return edit(); }) as never}
    load={async () => ({ subscriptions: [{ ...subscription, canceled }], next: "" }) as never} />);
  fireEvent.click(screen.getByRole("button", { name: "Show Stars subscriptions" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel renewal" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm cancel renewal" }));
  expect(await screen.findByText("Renewal canceled.")).toBeTruthy();
  expect(screen.queryByText("Could not confirm. Check your subscriptions before retrying.")).toBeNull();
});

// A refused deletion also covers a message or chat that is already gone, so it reads like a lost answer.
const chat: [string, string] = ["Could not confirm. Check the chat before retrying.", "Не удалось подтвердить. Проверьте чат перед повтором."];
const chats: [string, string] = ["Could not confirm. Check the chat list before retrying.", "Не удалось подтвердить. Проверьте список чатов перед повтором."];
test.each(outcomes(chat, chat, "refused"))("deleting one message (%s, %s)", async (language, _, deleteMessage, text) => {
  render(<TelegramLocaleProvider preference={language}><MessageDeletion chatId="42" messageId="9"
    deletionOptions={async () => ["everyone"]} deleteMessage={deleteMessage as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: word(language, "Delete message") }));
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Delete for everyone") }));
  expect(await screen.findByText(text)).toBeTruthy();
});
test.each(outcomes(chat, chat, "refused"))("deleting selected messages (%s, %s)", async (language, _, remove, text) => {
  render(<TelegramLocaleProvider preference={language}><BatchMessageDeletion chatId="42" ids={["9", "10"]} close={() => {}}
    actions={{ options: async () => ["everyone"], remove: remove as never }} /></TelegramLocaleProvider>);
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Delete selected for everyone") }));
  expect(await screen.findByText(text)).toBeTruthy();
});
test.each(outcomes(chats, chats, "refused"))("leaving a group (%s, %s)", async (language, _, leave, text) => {
  render(<TelegramLocaleProvider preference={language}><ChatLeave id="-42" name="Fixture" kind="group" onLeft={() => {}}
    actions={{ load: async () => ({ owner: false, canDelete: false }) as never, leave: leave as never }} /></TelegramLocaleProvider>);
  fireEvent.click(await screen.findByRole("button", { name: word(language, "Leave group") }));
  fireEvent.click(screen.getByRole("button", { name: word(language, "Confirm leave") }));
  expect(await screen.findByText(text)).toBeTruthy();
});

// Clearing a channel conversation reads the history again after a lost answer: an empty history is the fact.
test.each([["nothing left", [], "Conversation cleared."], ["message still there", [{ id: "15", text: "Kept", time: "", author: "Fixture" }],
  "Could not confirm. Check the chat before retrying."]] as const)("after a lost channel clear, %s", async (_, left, text) => {
  const loadHistory = vi.fn().mockResolvedValueOnce({ before: null, messages: [{ id: "15", text: "Kept", time: "", author: "Fixture" }] })
    .mockResolvedValue({ before: null, messages: left });
  render(<ChannelDirectMessages id="-42" channelName="Fixture channel" open={() => {}}
    load={async () => ({ id: "-43", name: "Fixture inbox", initials: "FI", color: "#246dbd", subtitle: "Channel inbox", messages: [] })}
    inboxActions={{ loadTopics: async () => ({ topics: [{ id: "8", name: "Correspondent", unread: 0, markedUnread: false }], next: null }),
      loadHistory, sendText: async () => ({ state: "failed" }), clearConversation: lost as never }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open channel inbox" }));
  fireEvent.click(await screen.findByRole("button", { name: "Correspondent" }));
  await screen.findByText("Kept");
  fireEvent.click(screen.getByRole("button", { name: "Clear all messages" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm clearing all messages" }));
  expect(await screen.findByText(text)).toBeTruthy();
});

// An empty list on screen is not an empty history: only the reread answer itself, with nothing earlier, proves it.
test.each([["an empty page with earlier messages left", []], ["the one loaded message deleted afterwards",
  [{ id: "15", text: "Kept", time: "", author: "Fixture" }]]] as const)("does not call a channel cleared for %s", async (_, left) => {
  const loadHistory = vi.fn().mockResolvedValueOnce({ before: null, messages: [{ id: "15", text: "Kept", time: "", author: "Fixture" }] })
    .mockResolvedValue({ before: "10", messages: left });
  let remove: (event: { id: string; messageIds: string[] }) => void = () => {};
  render(<ChannelDirectMessages id="-42" channelName="Fixture channel" open={() => {}}
    load={async () => ({ id: "-43", name: "Fixture inbox", initials: "FI", color: "#246dbd", subtitle: "Channel inbox", messages: [] })}
    inboxActions={{ loadTopics: async () => ({ topics: [{ id: "8", name: "Correspondent", unread: 0, markedUnread: false }], next: null }),
      loadHistory, sendText: async () => ({ state: "failed" }), clearConversation: lost as never,
      subscribeToDeletions: (listener) => { remove = listener; return () => {}; } }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open channel inbox" }));
  fireEvent.click(await screen.findByRole("button", { name: "Correspondent" }));
  await screen.findByText("Kept");
  fireEvent.click(screen.getByRole("button", { name: "Clear all messages" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm clearing all messages" }));
  await screen.findByText("Could not confirm. Check the chat before retrying.");
  await waitFor(() => expect(loadHistory).toHaveBeenCalledTimes(2));
  if (left.length) {
    await screen.findByText("Kept");
    act(() => remove({ id: "-43", messageIds: ["15"] }));
  }
  await waitFor(() => expect(screen.queryByText("Kept")).toBeNull());
  expect(screen.queryByText("Conversation cleared.")).toBeNull();
  expect(screen.getByText("Could not confirm. Check the chat before retrying.")).toBeTruthy();
});
