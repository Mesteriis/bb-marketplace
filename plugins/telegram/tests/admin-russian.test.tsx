// @vitest-environment jsdom
// Администрирование группы: настройки модерации и закрепление — целыми русскими фразами.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { makeTelegramPlural, makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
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

// Кнопка и подпись называют действие; ссылка-приглашение — не «приглашаем обновленных».
test("names administration actions by what they do", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Unban"), ru("Make administrator"), ru("Lift restrictions"), ru("Invite created."), ru("Revoke link"), ru("Expires"), ru("Join requests"), ru("Sign posts"), ru("Clear channel conversation"), ru("Discard")])
    .toEqual(["Разблокировать", "Назначить администратором", "Снять ограничения", "Ссылка создана.", "Отозвать ссылку", "Действует до", "Заявки на вступление", "Подписывать посты", "Очистить переписку канала", "Не сохранять"]);
  const plural = makeTelegramPlural("ru");
  expect([1, 2, 5].map((count) => plural(count, "{0} Stars every {1}", "{0} Stars every {1}", [count, "30 дней"])))
    .toEqual(["1 звезда каждые 30 дней", "2 звезды каждые 30 дней", "5 звёзд каждые 30 дней"]);
});

// Эти две фразы стоят и у настройки группы, и там, где грузится сам список тем (мини-приложения, пересылка).
test("keeps the forum topic loading phrases true where the topic list itself loads", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Loading forum topics…"), ru("Could not load forum topics.")]).toEqual(["Загрузка тем форума…", "Не удалось загрузить темы форума."]);
});
