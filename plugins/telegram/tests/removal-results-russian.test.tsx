// @vitest-environment jsdom
// Согласие на доступ ИИ и итоги удаления и очистки — целиком на языке интерфейса.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ClearChatHistoryByDate } from "../src/ui/clear-chat-history-by-date.tsx";
import { HistoryAccess } from "../src/ui/history-access.tsx";
import { MessageDeletion } from "../src/ui/message-deletion.tsx";
import { AgentAccessPanel } from "../src/ui/agent-access-panel.tsx";

afterEach(cleanup);
const show = (locale: "ru" | "en", node: ReactElement) => render(<TelegramLocaleProvider preference={locale}>{node}</TelegramLocaleProvider>);

// Что именно разрешает владелец: все агенты, поиск и чтение, сообщения всех участников, этот чат, до отключения.
test.each([
  ["ru", "Разрешить ИИ читать этот чат Telegram?",
    "Все агенты BB смогут искать и читать сообщения всех участников этого чата — до отключения доступа в сведениях о чате или выхода из аккаунта. Прочитанное может передаваться поставщику модели агента. Отключение прекращает новые чтения, но не возвращает уже прочитанное: оно остаётся в тредах BB, а переданное поставщику модели хранится по его правилам.", ["Отказать", "Разрешить чтение"]],
  ["en", "Allow AI to read this Telegram chat?",
    "All BB agents can search and read messages from everyone in this chat until you revoke access in Chat details or sign out of the account. What they read may be sent to the agent's model provider. Revoking stops new reads but does not take back what was already read: it stays in BB threads, and anything sent to the model provider is handled under that provider's terms.", ["Deny", "Allow reading"]],
] as const)("states the whole AI access consent in %s", (locale, title, body, buttons) => {
  const { container } = show(locale, <HistoryAccess payload={{ id: "-42", name: "Клуб" }} submit={vi.fn()} cancel={vi.fn()} />);
  expect(container.querySelector("strong")!.textContent).toBe(title);
  expect(container.querySelector("p")!.textContent).toBe(body);
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(buttons);
});

test.each([
  ["deleted", "Сообщение удалено."],
  ["refused", "Не удалось подтвердить. Проверьте чат перед повтором."],
] as const)("reports a message deletion that was %s in Russian", async (result, expected) => {
  show("ru", <MessageDeletion chatId="-42" messageId="5" deletionOptions={async () => ["self"]} deleteMessage={async () => result} />);
  fireEvent.click(screen.getByRole("button", { name: "Удалить сообщение" }));
  fireEvent.click(await screen.findByRole("button", { name: "Удалить у меня" }));
  expect(await screen.findByText(expected)).toBeTruthy();
});

test.each([
  ["deleted", "Telegram подтвердил очистку истории за выбранные даты."],
  ["refused", "Не удалось подтвердить. Проверьте чат перед повтором."],
  ["unknown", "Не удалось подтвердить. Проверьте чат перед повтором."],
  ["localUnconfirmed", "Telegram очистил историю. BB не смог подтвердить очистку локальных копий."],
] as const)("reports a history clearing that ended %s in Russian", async (result, expected) => {
  show("ru", <ClearChatHistoryByDate name="Анна" clearInbox={async () => result} />);
  fireEvent.click(screen.getByRole("button", { name: "Очистить историю по датам" }));
  fireEvent.change(await screen.findByLabelText("От"), { target: { value: "2026-01-02" } });
  fireEvent.change(screen.getByLabelText("До"), { target: { value: "2026-01-02" } });
  fireEvent.click(screen.getByRole("button", { name: "Проверить даты" }));
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить очистку истории" }));
  expect((await screen.findByRole("status")).textContent).toBe(expected);
});

// Где владелец включает агентов: что доступно им без разрешения и что — только после него.
test.each([
  ["ru", "Агенты BB могут искать чаты по названию или имени пользователя и без отдельного разрешения получать их названия и ID — до 40 за запрос, кроме секретных чатов и чатов с защитой содержимого. Сообщения доступны им только там, где разрешено чтение."],
  ["en", "BB agents can search chats by name or username and get their titles and IDs without separate permission — up to 40 per query, except secret chats and chats with protected content. Messages are available to them only where reading is allowed."],
] as const)("says in agent settings what agents see without permission, in %s", async (locale, expected) => {
  show(locale, <AgentAccessPanel inline read={async () => ({ history: false, send: false, read: false })} change={vi.fn()} disconnect={vi.fn()} />);
  expect(await screen.findByText(expected)).toBeTruthy();
});
