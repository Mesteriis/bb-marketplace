// @vitest-environment jsdom
// Две формы сообщения о неизвестном исходе: безвредное действие и действие с последствиями; отказ самого вызова говорит прямо.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ru from "../src/ui/i18n/ru.json";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ContactBirthdaySuggestion } from "../src/ui/contact-birthday-suggestion.tsx";
import { ContactEditor } from "../src/ui/contact-editor.tsx";
import { DownloadQueue } from "../src/ui/download-queue.tsx";
import { StarSubscriptions } from "../src/ui/star-subscriptions.tsx";

afterEach(cleanup);
const lost = async (): Promise<never> => { throw new Error("Connection lost"); };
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
  ["Not done: the suggestion was not sent.", "Не выполнено: предложение не отправлено."], "unavailable"))(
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
  ["Not done: the contact was not removed.", "Не выполнено: контакт не удалён."], false))(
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
  ["Not done: the subscription was not changed.", "Не выполнено: подписка не изменена."], "unavailable"))(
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
