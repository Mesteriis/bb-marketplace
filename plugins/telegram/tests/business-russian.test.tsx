// @vitest-environment jsdom
// Telegram для бизнеса: официальные термины, целые фразы, действие в подписи кнопки.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ru from "../src/ui/i18n/ru.json";
import { BusinessBotSettings } from "../src/ui/business-bot.tsx";
import { BusinessHoursSettings } from "../src/ui/business-hours.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";

afterEach(cleanup);
const tr = makeTelegramTranslator("ru");

test("names the hours controls by what they do", async () => {
  render(<TelegramLocaleProvider preference="ru"><BusinessHoursSettings read={async () => ({ hours: null, revision: "a".repeat(64), zones: [{ id: "Europe/Madrid", name: "Madrid" }] })} save={async () => "saved"} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить часы" }));
  fireEvent.click(await screen.findByRole("button", { name: "Добавить период открытия" }));
  for (const name of ["День открытия", "День закрытия"]) expect(screen.getByRole("combobox", { name })).toBeTruthy();
  for (const name of ["Время открытия", "Время закрытия"]) expect(screen.getByLabelText(name)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Сохранить часы" })).toBeTruthy();
});

test.each([
  ["Reload hours", "Обновить часы"],
  ["Enable away message", "Отправлять «Нет на месте»"],
  ["Disconnect bot", "Отключить бота"],
  ["Load greeting", "Загрузить приветствие"],
  ["Load address", "Загрузить адрес"],
  ["Business start page", "Вид нового чата"],
  ["Business chat links", "Ссылки для клиентов"],
])("words %s", (english, russian) => {
  expect(tr(english)).toBe(russian);
});

test("uses no «частный чат» and no word-for-word Business calques", () => {
  // «Create a private chat» opens a dialog that creates a private group or channel, not a one-to-one chat.
  const values = Object.entries(ru as Record<string, string>)
    .filter(([key]) => key !== "Create a private chat" && /business|private chat|greeting|away|start page/i.test(key)).map(([, value]) => value);
  expect(values.filter((value) => /частн|деловой|делов(ые|ое|ого)|инвалид|груза|спас|сэконом/i.test(value))).toEqual([]);
});

test("asks to confirm a connection and states the start page limits as whole phrases", () => {
  expect(tr("Confirm the connection for {0} with the access shown above?", ["Анна"])).toBe("Подтвердить подключение: Анна — с доступом, указанным выше?");
  expect(tr("Use up to {0} characters for the title and {1} for the message.", [32, 70])).toBe("Не больше символов: 32 в заголовке и 70 в тексте.");
});

test("names the business bot permissions and the chat rule in Russian", async () => {
  render(<TelegramLocaleProvider preference="ru"><BusinessBotSettings read={async () => ({ connection: null, identity: null, revision: "a".repeat(64) })}
    find={async () => ({ id: "54", name: "Помощник", username: "fixture_bot" })} save={async () => "saved" as const} approve={async () => "saved" as const}
    findRecipients={async () => []} knownChats={[]} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить бизнес-бота" }));
  fireEvent.change(await screen.findByLabelText("Имя пользователя бота"), { target: { value: "@fixture_bot" } });
  fireEvent.click(screen.getByRole("button", { name: "Найти бота" }));
  for (const name of ["Отвечать на сообщения", "Отмечать сообщения прочитанными", "Удалять сообщения, отправленные ботом", "Удалять любые сообщения",
    "Менять имя профиля", "Менять «О себе»", "Менять фото профиля", "Менять имя пользователя", "Видеть подарки и звёзды", "Продавать подарки",
    "Менять настройки подарков", "Передавать и улучшать подарки", "Переводить звёзды", "Управлять историями"]) {
    expect(await screen.findByRole("checkbox", { name })).toBeTruthy();
  }
  expect(screen.getByRole("combobox", { name: "Какие чаты" })).toBeTruthy();
});
