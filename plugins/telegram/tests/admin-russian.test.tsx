// @vitest-environment jsdom
// Администрирование группы: настройки модерации и закрепление — целыми русскими фразами.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { makeTelegramPlural, makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ChannelDirectMessages } from "../src/ui/channel-direct-messages.tsx";
import { ChatEvents } from "../src/ui/chat-events.tsx";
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

// Бессрочная ссылка в журнале: «Действует до · Никогда» читалось бы как «не действует».
test.each([
  ["ru", "Недавние действия", "Сведения о ссылке", ["Название · Гости", "Срок действия · Бессрочно"], "Срок действия · "],
  ["en", "Recent actions", "Invite link details", ["Name · Гости", "Expiry · Never"], "Expiry · "],
] as const)("describes an invite link without expiry in the event log (%s)", async (locale, log, details, endless, dated) => {
  const invite = (expiresAt: number) => ({ settings: { name: "Гости", expiresAt } });
  const load = async () => ({ events: [
    { id: "1", date: 100, actor: "Анна", action: "Invite link created", invite: invite(0) },
    { id: "2", date: 100, actor: "Анна", action: "Invite link created", invite: invite(1_900_000_000) },
  ], next: null });
  const { container } = render(<TelegramLocaleProvider preference={locale}><ChatEvents chatId="-42" load={load} /></TelegramLocaleProvider>);
  const panel = screen.getByText(log).closest("details")!;
  panel.open = true;
  fireEvent(panel, new Event("toggle"));
  await screen.findAllByText(details);
  const lists = Array.from(container.querySelectorAll("li li, details details ul")).filter((node) => node.tagName === "UL");
  expect(Array.from(lists[0]!.querySelectorAll("li")).map((item) => item.textContent)).toEqual([...endless]);
  expect(lists[1]!.querySelectorAll("li")[1]!.textContent!.startsWith(dated)).toBe(true);
});

test.each([
  [1, "Отметить как прочитанное: Гость"],
  [0, "Отметить как непрочитанное: Гость"],
] as const)("names the inbox read button in whole Russian (unread %i)", async (unread, name) => {
  const inbox = { id: "-43", name: "Входящие", initials: "В", color: "#246dbd", subtitle: "Channel inbox", messages: [] };
  russian(<ChannelDirectMessages id="-42" channelName="Канал" load={async () => inbox} open={vi.fn()}
    inboxActions={{ loadTopics: async () => ({ topics: [{ id: "8", name: "Гость", unread, markedUnread: false }], next: null }),
      loadHistory: async () => ({ before: null, messages: [] }), sendText: async () => ({ state: "failed" }), mark: async () => null }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Открыть сообщения канала" }));
  expect(await screen.findByRole("button", { name })).toBeTruthy();
});

test("calls a link name a name of a thing and dates a subscriber's joining", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Name "), ru("Name · "), ru("Joined "), ru("Revoke this invite?")])
    .toEqual(["Название ", "Название · ", "Дата вступления: ", "Отозвать эту ссылку?"]);
  expect([ru("Opening topic…"), ru("Loading contacts…"), ru("Loading channel messages…"), ru("Loading saved GIFs…"), ru("The reply target is no longer available.")])
    .toEqual(["Открытие темы…", "Загрузка контактов…", "Загрузка сообщений канала…", "Загрузка сохранённых GIF…", "Сообщение, на которое вы отвечаете, больше недоступно."]);
});
