// @vitest-environment jsdom
// Строки, которые выводились без перевода: по-русски целиком.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { repeatLabel } from "../src/ui/attachment-delivery.tsx";
import { ChatMembers } from "../src/ui/chat-members.tsx";
import { ProfileEmojiEditor } from "../src/ui/profile-emoji-status.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test("names repeat periods in the interface language and keeps the English ones", () => {
  expect([86400, 604800, 172800, 1814400, 300].map((seconds) => repeatLabel(seconds, "ru")))
    .toEqual(["Каждый день", "Каждую неделю", "Раз в 2 дня", "Раз в 21 день", "Раз в 5 минут"]);
  expect([86400, 604800, 172800, 300].map((seconds) => repeatLabel(seconds, "en"))).toEqual(["Every day", "Every week", "Every 2 days", "Every 5 min"]);
});

test("shows the emoji status editor in Russian", async () => {
  russian(<ProfileEmojiEditor status={null} reload={async () => {}} actions={{
    list: async () => [{ key: "a", section: "themed", emoji: "1" }, { key: "b", section: "recent", emoji: "2" }] as never,
    save: async () => "changed" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Выбрать эмодзи-статус" }));
  expect(await screen.findByRole("group", { name: "Рекомендуемые" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Недавние" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Рекомендуемые: эмодзи 1" }));
  expect(screen.getByRole("option", { name: "Пока не измените" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить эмодзи-статус" }));
  expect((await screen.findByRole("status")).textContent).toBe("Эмодзи-статус изменился в Telegram. Проверьте текущий перед сохранением.");
});

test("names member roles in Russian", async () => {
  const { container } = russian(<ChatMembers chatId="-42" load={async () => ({ next: null, members: [{ id: "9", name: "Анна", role: "admin" as const }] })} />);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await screen.findByText("Анна");
  expect(container.querySelector("li")!.textContent).toContain("Анна · Администратор");
});

// Фразы из форума, сообщества, наборов и редактора: перевод есть в словаре.
test("has Russian for the lines that used to be shown as they were written", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Select the original photo as the reply, or remove the drawing."), ru("Draft restored."), ru("This topic cannot send the stashed draft."),
    ru("Approve {0}", ["Анна"]), ru("Decline {0}", ["Анна"]), ru("text"), ru("The order changed in Telegram.")])
    .toEqual(["Выберите для ответа исходное фото или уберите рисунок.", "Черновик восстановлен.", "В эту тему нельзя отправить отложенный черновик.",
      "Одобрить: Анна", "Отклонить: Анна", "текст", "Порядок изменился в Telegram."]);
});

test.each([
  ["ru", "Снять права администратора", "Подтверждение снятия прав администратора", "Снять права администратора с участника Анна?", ["Снять права", "Отмена"]],
  ["en", "Remove administrator rights", "Confirm administrator demotion", "Remove administrator rights from Анна?", ["Remove rights", "Cancel"]],
] as const)("asks the whole administrator demotion question in %s", async (locale, open, title, question, buttons) => {
  const { container } = render(<TelegramLocaleProvider preference={locale}><ChatMembers chatId="-42" demote={vi.fn()} load={async () => ({ next: null,
    members: [{ id: "9", name: "Анна", role: "admin" as const, canDemote: true as const }] })} /></TelegramLocaleProvider>);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  fireEvent.click(await screen.findByRole("button", { name: open }));
  const review = screen.getByRole("group", { name: title });
  expect(review.querySelector("p")!.textContent).toBe(question);
  expect(Array.from(review.querySelectorAll("button"), (button) => button.textContent)).toEqual(buttons);
});
