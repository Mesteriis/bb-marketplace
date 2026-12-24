// @vitest-environment jsdom
// Настройки уведомлений, конфиденциальности и профиля: всё, что видит пользователь, — по-русски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SuggestProfilePhoto } from "../src/ui/contact-photo-suggestion.tsx";
import { AvatarEditor } from "../src/ui/avatar-editor.tsx";
import { ChatNotifications } from "../src/ui/chat-notifications.tsx";
import { AutoDeleteTimer } from "../src/ui/default-auto-delete.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { NotificationDefaults } from "../src/ui/notification-defaults.tsx";
import { ReactionNotificationSettings } from "../src/ui/reaction-notification-settings.tsx";
import { SecondaryAvatarEditor } from "../src/ui/secondary-avatar-editor.tsx";

// В jsdom нет canvas: подготовка файла подменена, проверяется только подпись.
vi.mock("../src/ui/prepare-photo.ts", async (original) => ({ ...await original<typeof import("../src/ui/prepare-photo.ts")>(), preparePhoto: async () => "cGhvdG8=" }));
afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const texts = (selector: string) => Array.from(document.querySelectorAll(selector), (node) => node.textContent);
function open(container: HTMLElement) {
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

test("shows every chat notification control in Russian", async () => {
  russian(<ChatNotifications id="-42" chatNotificationState={async () => ({ mode: "default", preview: "default", savedSounds: [] })}
    setChatNotificationMode={async () => "updated"} setChatNotificationOverride={async () => "updated"} />);
  const bell = screen.getByRole("button", { name: "Настройки уведомлений: Чат" });
  fireEvent.click(bell);
  expect(await screen.findByRole("group", { name: "Уведомления: Чат" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Используются настройки Telegram по умолчанию.");
  for (const name of ["Настройки Telegram по умолчанию", "Отключить уведомления навсегда", "Включить уведомления", "Сохранить показ текста"])
    expect(screen.getByRole("button", { name })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Отключить уведомления на"), { target: { value: "custom" } });
  expect(texts('select option[value="Minutes"], select option[value="Hours"], select option[value="Days"]')).toEqual(["минуты", "часы", "дни"]);
  expect(texts('option[value="show"], option[value="hide"]')).toEqual(["Показывать текст сообщения", "Скрывать текст сообщения"]);
});

test("says in Russian that notification settings are unavailable", async () => {
  russian(<ChatNotifications id="-42" topicId={7} chatNotificationState={async () => null} setChatNotificationMode={async () => "updated"} />);
  fireEvent.click(screen.getByRole("button", { name: "Настройки уведомлений: Тема" }));
  expect(await screen.findByText("Настройки уведомлений Telegram недоступны.")).toBeTruthy();
});

test("names the avatar editor controls without English object names", () => {
  russian(<AvatarEditor label="personal contact photo" version="1" disabled={false} canRemove
    save={async () => "saved"} remove={async () => "saved"} reload={async () => ({ version: "1", canRemove: true })} />);
  expect(screen.getByLabelText("Выбрать личное фото контакта")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Удалить личное фото контакта" })).toBeTruthy();
});

test.each([
  ["public profile photo", "Публичное фото профиля"],
  ["personal contact photo", "Личное фото контакта"],
] as const)("reports the missing %s as a whole Russian phrase", async (label, title) => {
  const { container } = russian(<SecondaryAvatarEditor label={label} description="" disabled={false}
    actions={{ load: async () => null, save: async () => "saved", remove: async () => "saved" }} />);
  open(container);
  expect(await screen.findByText(`${title} недоступно.`)).toBeTruthy();
});

test.each([
  [true, "таймер чата"],
  [false, "таймер по умолчанию"],
] as const)("names the auto-delete timer buttons in Russian (chat %s)", async (chat, timer) => {
  const { container } = russian(<AutoDeleteTimer {...(chat ? { chat: true } : {})}
    actions={{ load: async () => ({ days: 0, editable: true }), save: async () => "saved" }} />);
  open(container);
  expect(await screen.findByRole("button", { name: `Сохранить ${timer}` })).toBeTruthy();
});

test("names the reaction notification kinds in Russian", async () => {
  const value = { messages: "all", stories: "contacts", votes: "none", preview: true, savedSounds: [] } as const;
  const { container } = russian(<ReactionNotificationSettings actions={{ load: async () => ({ ...value, savedSounds: [] }), save: async () => "saved" }} />);
  open(container);
  await screen.findByRole("button", { name: "Сохранить настройки реакций" });
  expect(Array.from(document.querySelectorAll("fieldset > label:has(select)"), (node) => node.firstChild!.textContent))
    .toEqual(["Реакции на сообщение", "Реакции на историю", "Голоса в опросах"]);
});

test("translates the settings lines that had no key", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Available", "Already taken", "Invalid username", "Collectible username", "Availability could not be checked"].map((key) => ru(key)))
    .toEqual(["Свободно", "Уже занято", "Недопустимое имя пользователя", "Коллекционное имя пользователя", "Не удалось проверить, свободно ли имя"]);
  expect(["Photo saved.", "Video avatar saved.", "Photo removed.", "Notification sound saved.", "Notification sound removed.", "Play profile video", "Play chat profile video", "Telegram bot", "Age verification"].map((key) => ru(key)))
    .toEqual(["Фото сохранено.", "Видеоаватар сохранён.", "Фото удалено.", "Звук уведомления сохранён.", "Звук уведомления удалён.", "Воспроизвести видео профиля", "Воспроизвести видео чата", "Бот Telegram", "Подтверждение возраста"]);
  expect([ru("Generating link…"), ru("Save birthday"), ru("Unlimited gifts"), ru("Everybody"), ru("Share read time"), ru("Show 18+ Content"), ru("Reload new chat privacy")])
    .toEqual(["Создание ссылки…", "Сохранить день рождения", "Обычные подарки", "Все", "Показывать моё время прочтения", "Показывать материалы 18+", "Обновить настройку новых чатов"]);
});

// «Defaults for » + название раздела в нижнем регистре давало «для частные чаты».
test.each([
  ["private", "Общие настройки для личных чатов"],
  ["groups", "Общие настройки для групп"],
  ["channels", "Общие настройки для каналов"],
] as const)("titles the %s notification defaults in one grammatical phrase", async (scope, title) => {
  const { container } = russian(<NotificationDefaults inline actions={{ load: async () => ({ muted: false, preview: true, pinned: true, mentions: true, savedSounds: [] }), save: async () => "saved" }} />);
  if (scope !== "private") fireEvent.click(screen.getByRole("button", { name: scope === "groups" ? "Группы" : "Каналы" }));
  await screen.findByText(title);
  expect(container.querySelector("legend")!.textContent).toBe(title);
});

// На снимке 360 px: «Сохранить закреплённые» и «Сохранить истории» читались как сохранение сообщений и историй.
test("says that the save buttons keep a notification setting", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Save pin notifications", "Save mention notifications", "Save story notifications", "Save story author setting"].map((key) => ru(key)))
    .toEqual(["Сохранить уведомления о закреплении", "Сохранить уведомления об упоминаниях", "Сохранить уведомления об историях", "Сохранить показ автора"]);
});

test.each([
  ["public profile photo", "Не удалось загрузить публичное фото профиля."],
  ["personal contact photo", "Не удалось загрузить личное фото контакта."],
] as const)("says that loading the %s failed", async (label, message) => {
  const { container } = russian(<SecondaryAvatarEditor label={label} description="" disabled={false}
    actions={{ load: async () => { throw new Error("offline"); }, save: async () => "saved", remove: async () => "saved" }} />);
  open(container);
  expect((await screen.findByRole("alert")).textContent).toBe(`${message} Повторить`);
});

// Замечания ревью: подпись не требует падежа от вариантов, одно действие — одно выражение.
test("keeps one expression for one thing across the settings", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Notify about stories from "), ru("Private chats"), ru("Discard photo"), ru("Discard video"), ru("Confirm remove"), ru("Remove track")])
    .toEqual(["Чьи истории присылать в уведомлениях ", "Личные чаты", "Не сохранять фото", "Не сохранять видео", "Удалить", "Удалить трек"]);
  expect([ru("Privacy exceptions"), ru("Review privacy exception"), ru("Could not load Telegram privacy exceptions.")])
    .toEqual(["Исключения конфиденциальности", "Проверка исключения конфиденциальности", "Не удалось загрузить исключения конфиденциальности Telegram."]);
});

// Фото в предложении не сохраняют, а отправляют собеседнику — отказ называется так же.
test("calls dropping a suggested photo not sending it", async () => {
  russian(<SuggestProfilePhoto id="-42" userId="9" name="Анна" send={async () => "sent"} />);
  fireEvent.change(screen.getByLabelText("Выберите фото для предложения"), { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
  expect(await screen.findByRole("button", { name: "Не отправлять фото" })).toBeTruthy();
});
