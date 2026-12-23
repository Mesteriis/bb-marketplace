// @vitest-environment jsdom
// Администрирование группы: настройки модерации и закрепление — целыми русскими фразами.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { GroupModerationSetting } from "../src/ui/group-moderation-setting.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);

test.each([
  ["forum", "Темы форума", "В группе включены темы форума.", "Отключить темы", "Темы форума отключены."],
  ["approval", "Одобрение новых участников", "Прямые заявки на вступление одобряют администраторы.", "Разрешить вступать сразу", "Одобрение заявок отключено."],
  ["joinToSend", "Вступление перед отправкой", "Писать в обсуждении можно только после вступления в группу.", "Разрешить писать без вступления", "Вступать, чтобы писать, больше не нужно."],
  ["members", "Видимость участников", "Обычным участникам видны только администраторы и боты.", "Показать список участников", "Список участников показан."],
  ["spam", "Агрессивный антиспам", "Агрессивный антиспам включён.", "Отключить агрессивный антиспам", "Агрессивный антиспам отключён."],
  ["history", "История для новых участников", "Новые участники видят прежние сообщения.", "Скрыть историю от новых участников", "История скрыта от новых участников."],
  ["content", "Защита содержимого", "Telegram запрещает сохранять, пересылать и копировать материалы этого чата.", "Отключить защиту содержимого", "Защита содержимого отключена."],
] as const)("shows and switches the %s setting in Russian", async (kind, title, state, action, done) => {
  const { container } = russian(<GroupModerationSetting chatId="-42" kind={kind} actions={{ load: async () => ({ enabled: true, editable: true }), save: async () => "saved" }} />);
  expect(container.querySelector("summary")!.textContent).toBe(title);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  const button = await screen.findByRole("button", { name: action });
  expect(container.querySelector("p")!.textContent).toBe(state);
  fireEvent.click(button);
  expect((await screen.findByRole("status")).textContent).toBe(done);
});

test.each([
  ["changed", "Настройка «Темы форума» изменилась в Telegram. Обновить темы форума"],
  ["unavailable", "Telegram не сохранил настройку тем форума. Обновить темы форума"],
] as const)("says what went wrong when saving ended %s", async (result, expected) => {
  const { container } = russian(<GroupModerationSetting chatId="-42" kind="forum" actions={{ load: async () => ({ enabled: true, editable: true }), save: async () => result }} />);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  fireEvent.click(await screen.findByRole("button", { name: "Отключить темы" }));
  expect((await screen.findByRole("alert")).textContent).toBe(expected);
});
