// @vitest-environment jsdom
// Подтверждения удаления и очистки целиком, как они выходят на экран вместе с именем и датами.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ClearChatHistoryByDate } from "../src/ui/clear-chat-history-by-date.tsx";
import { GlobalSearchResults } from "../src/ui/global-search.tsx";
import { RemovePollOption } from "../src/ui/poll-options.tsx";

afterEach(cleanup);

const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test.each([
  { scope: "everyone" as const, question: "Удалить у обоих участников сообщения в чате Анна за 2026-01-02?" },
  { scope: "self" as const, question: "Удалить только у себя сообщения в чате Анна за 2026-01-02?" },
])("asks in Russian before clearing history for $scope", async ({ scope, question }) => {
  russian(<ClearChatHistoryByDate id="42" name="Анна" actions={{ load: async () => [scope], clear: vi.fn() }} />);
  fireEvent.click(screen.getByRole("button", { name: "Очистить историю по датам" }));
  fireEvent.change(await screen.findByLabelText("От"), { target: { value: "2026-01-02" } });
  fireEvent.change(screen.getByLabelText("До"), { target: { value: "2026-01-02" } });
  fireEvent.change(screen.getByLabelText("Удалить для"), { target: { value: scope } });
  fireEvent.click(screen.getByRole("button", { name: "Проверить даты" }));
  expect(screen.getByRole("group", { name: "Проверить удаление истории" }).querySelector("p")?.textContent).toBe(question);
});

test("asks in Russian before clearing a channel conversation for a period", async () => {
  russian(<ClearChatHistoryByDate name="Анна" clearInbox={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Очистить историю по датам" }));
  fireEvent.change(await screen.findByLabelText("От"), { target: { value: "2026-01-02" } });
  fireEvent.change(screen.getByLabelText("До"), { target: { value: "2026-01-05" } });
  fireEvent.click(screen.getByRole("button", { name: "Проверить даты" }));
  expect(screen.getByRole("group", { name: "Проверить удаление истории" }).querySelector("p")?.textContent)
    .toBe("Удалить сообщения в переписке канала: Анна с 2026-01-02 по 2026-01-05?");
});

test("asks in Russian before removing a poll answer", async () => {
  russian(<RemovePollOption text="Пицца" check={async () => true} remove={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Удалить вариант ответа: Пицца" }));
  const review = await screen.findByRole("group", { name: "Проверить удаление ответа" });
  expect(within(review).getByText("Пицца").closest("p")?.textContent).toBe("Удалить Пицца из этого опроса у всех?");
});

test("names the recent tag history being cleared in Russian", async () => {
  russian(<GlobalSearchResults mode="public" query="" search={vi.fn()} open={vi.fn()} changeQuery={vi.fn()}
    recentTags={{ load: async () => ["#one", "$TICKER"], remove: vi.fn(), clear: vi.fn() }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Очистить историю хештегов" }));
  expect(screen.getByText("Очистить все недавние хештеги?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Очистить хештеги" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Очистить историю кэштегов" }));
  expect(screen.getByText("Очистить все недавние кэштеги?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Очистить кэштеги" })).toBeTruthy();
});
