// @vitest-environment jsdom
// Строки адаптера, которые доходят до экрана: журнал действий чата, платные реакции и подписи, переведённые заново.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ChatEvents } from "../src/ui/chat-events.tsx";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import ru from "../src/ui/i18n/ru.json";
import { MessageReactions } from "../src/ui/message-reactions.tsx";

afterEach(cleanup);
const expected: Record<string, string> = {
  "Content protection enabled": "Защита контента включена",
  "Content protection disabled": "Защита контента выключена",
  "History shown to new members": "История открыта новым участникам",
  "History hidden from new members": "История скрыта от новых участников",
  "Aggressive anti-spam enabled": "Агрессивный антиспам включён",
  "Aggressive anti-spam disabled": "Агрессивный антиспам выключен",
  "Member invitations allowed": "Участникам разрешено приглашать",
  "Member invitations restricted": "Участникам запрещено приглашать",
  "Channel signatures enabled": "Подписи в канале включены",
  "Channel signatures disabled": "Подписи в канале выключены",
  "Channel author profiles shown": "Профили авторов в канале показаны",
  "Channel author profiles hidden": "Профили авторов в канале скрыты",
  "Topics enabled": "Темы включены",
  "Topics disabled": "Темы выключены",
  "Joined through a folder invite": "Вход по ссылке на папку",
  "Joined through an invite link": "Вход по ссылке-приглашению",
  "Ban duration changed": "Срок блокировки изменён",
  "Chat sender banned": "Чат-отправитель заблокирован",
  "Member banned": "Участник заблокирован",
  "Chat sender unbanned": "Чат-отправитель разблокирован",
  "Member unbanned": "Участник разблокирован",
  "Member removed": "Участник удалён",
  "Member restrictions lifted": "Ограничения участника сняты",
  "Member restricted": "Участник ограничен",
  "Restriction duration changed": "Срок ограничения изменён",
  "Topic created": "Тема создана",
  "Topic deleted": "Тема удалена",
  "Topic closed": "Тема закрыта",
  "Topic reopened": "Тема снова открыта",
  "Topic hidden": "Тема скрыта",
  "Topic shown": "Тема показана",
  "Topic renamed": "Тема переименована",
  "Topic edited": "Тема изменена",
  "Topic unpinned": "Тема откреплена",
  "Pinned topic changed": "Закреплённая тема изменена",
  "Topic pinned": "Тема закреплена",
  "Member joined": "Участник вступил",
  "Member left": "Участник вышел",
  "Member invited": "Участник приглашён",
  "Administrator status changed": "Права администратора изменены",
  "Member restrictions changed": "Ограничения участника изменены",
  "Member tag changed": "Тег участника изменён",
  "Join request approved": "Заявка на вступление одобрена",
  "Invite link edited": "Ссылка-приглашение изменена",
  "Invite link revoked": "Ссылка-приглашение отозвана",
  "Revoked invite link deleted": "Отозванная ссылка удалена",
  "Default member permissions changed": "Разрешения участников изменены",
  "Auto-delete timer changed": "Таймер автоудаления изменён",
  "Available reactions changed": "Список реакций изменён",
  "Linked discussion changed": "Связанное обсуждение изменено",
  "Message Edited": "Сообщение изменено",
  "Message Deleted": "Сообщение удалено",
  "Message Pinned": "Сообщение закреплено",
  "Message Unpinned": "Сообщение откреплено",
  "Poll Stopped": "Опрос остановлен",
  "Member Joined By Invite Link": "Вход по ссылке-приглашению",
  "Member Subscription Extended": "Подписка участника продлена",
  "Background Changed": "Фон изменён",
  "Description Changed": "Описание изменено",
  "Emoji Status Changed": "Эмодзи-статус изменён",
  "Location Changed": "Адрес изменён",
  "Photo Changed": "Фото изменено",
  "Slow Mode Delay Changed": "Интервал медленного режима изменён",
  "Sticker Set Changed": "Набор стикеров изменён",
  "Custom Emoji Sticker Set Changed": "Набор эмодзи изменён",
  "Title Changed": "Название изменено",
  "Username Changed": "Имя пользователя изменено",
  "Active Usernames Changed": "Активные имена пользователя изменены",
  "Accent Color Changed": "Цвет оформления изменён",
  "Profile Accent Color Changed": "Цвет профиля изменён",
  "Automatic Translation Toggled": "Настройка автоперевода изменена",
  "Has Protected Content Toggled": "Защита контента изменена",
  "Invites Toggled": "Право приглашать изменено",
  "Is All History Available Toggled": "Доступ новых участников к истории изменён",
  "Has Aggressive Anti Spam Enabled Toggled": "Агрессивный антиспам изменён",
  "Sign Messages Toggled": "Подписи в канале изменены",
  "Show Message Sender Toggled": "Показ профилей авторов изменён",
  "Is Forum Toggled": "Настройка тем изменена",
  "Video Chat Created": "Видеочат начат",
  "Video Chat Ended": "Видеочат завершён",
  "Video Chat Mute New Participants Toggled": "Настройка звука новых участников видеочата изменена",
  "Video Chat Participant Is Muted Toggled": "Микрофон участника видеочата переключён",
  "Video Chat Participant Volume Level Changed": "Громкость участника видеочата изменена",
  "Forum Topic Created": "Тема создана",
  "Forum Topic Edited": "Тема изменена",
  "Forum Topic Toggle Is Closed": "Тема закрыта или открыта",
  "Forum Topic Toggle Is Hidden": "Тема скрыта или показана",
  "Forum Topic Deleted": "Тема удалена",
  "Forum Topic Pinned": "Закрепление темы изменено",
  "Chat event": "Действие в чате",
  "Chat Join By Link": "Вход по ссылке-приглашению",
  "Video sticker preview": "Предпросмотр видеостикера",
  "Sticker preview": "Предпросмотр стикера",
  "Select a chat to see its details.": "Выберите чат, чтобы увидеть сведения о нём.",
  "Anonymous": "Аноним",
  "Telegram reactor": "Пользователь Telegram"
};

test("translates every label the adapter can show", () => {
  const actual = Object.fromEntries(Object.keys(expected).map((key) => [key, (ru as Record<string, string>)[key]]));
  expect(actual).toEqual(expected);
});

test("shows a recent action in Russian", async () => {
  render(<TelegramLocaleProvider preference="ru"><ChatEvents chatId="-42" load={async () => ({
    events: [{ id: "3", date: 123, actor: "Fixture", action: "Member banned" }], next: null,
  })} /></TelegramLocaleProvider>);
  const details = screen.getByText("Недавние действия").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect(await screen.findByText(/Участник заблокирован/)).toBeTruthy();
  expect(screen.queryByText(/Member banned/)).toBeNull();
});

test("names unnamed paid reactors in Russian and keeps real names", async () => {
  render(<TelegramLocaleProvider preference="ru"><MessageReactions chatId="-42" messageId="25"
    reactions={{ tags: false, items: [{ type: { kind: "paid" }, count: 10, chosen: false }] }}
    actions={{ listReactions: async () => [], setReaction: async () => true, loadPaidPeople: async () => [
      { name: "Anonymous", stars: 10, top: true, own: false, anonymous: true },
      { name: "Telegram reactor", stars: 5, top: false, own: false, anonymous: false },
      { name: "Fixture Person", stars: 1, top: false, own: false, anonymous: false },
    ] }} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Показать лучшие платные реакции" }));
  expect(await screen.findByText("Аноним")).toBeTruthy();
  expect(screen.getByText("Пользователь Telegram")).toBeTruthy();
  expect(screen.getByText("Fixture Person")).toBeTruthy();
});
