// @vitest-environment jsdom
// Настройки памяти, прокси, папок и загрузок: всё, что видит пользователь, — по-русски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { ChatBusinessBot } from "../src/ui/chat-business-bot.tsx";
import { ChatAutomaticMedia } from "../src/ui/automatic-media.tsx";
import { FolderNavigation } from "../src/ui/folder-navigation.tsx";
import { FolderSettings } from "../src/ui/folder-settings.tsx";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { ProxySettings } from "../src/ui/proxy-settings.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const open = (details: HTMLDetailsElement) => { details.open = true; fireEvent(details, new Event("toggle")); };

test("names the automatic download limits of one chat in Russian", async () => {
  const limits = { photo: 1, video: 2, file: 3 };
  russian(<ChatAutomaticMedia defaults={limits} save={async (value) => value} />);
  fireEvent.change(screen.getByLabelText("Правило загрузки"), { target: { value: "custom" } });
  for (const name of ["Фотографии — лимит (МиБ)", "Видео и GIF — лимит (МиБ)", "Документы и аудио — лимит (МиБ)"])
    expect(screen.getByLabelText(name)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить загрузку для чата" }));
  expect((await screen.findByRole("status")).textContent).toBe("Настройки автозагрузки для чата сохранены.");
});

test.each([
  ["Подключаться напрямую", "Не удалось перейти на прямое подключение."],
  ["Включить", "Не удалось включить прокси."],
] as const)("explains in Russian why «%s» failed", async (action, message) => {
  const rows = [{ id: 1, server: "proxy.example", port: 443, kind: "socks5" as const, enabled: action !== "Включить" }];
  const { container } = russian(<ProxySettings actions={{ load: async () => rows, save: async () => rows[0]!, change: async () => { throw new Error("offline"); }, ping: async () => 1 }} />);
  open(container.querySelector("details")!);
  fireEvent.click(await screen.findByRole("button", { name: action }));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
});

test("describes a collapsed folder branch in Russian", () => {
  russian(<FolderNavigation folders={[{ id: 1, title: "Работа" }, { id: 2, title: "Работа.Отчёты" }]} selected={2} select={() => {}}
    unreadBadges={new Map([[2, 1]])} />);
  const toggle = screen.getByRole("button", { name: "Папка Работа: Свернуть" });
  fireEvent.click(toggle);
  expect(screen.getByRole("button", { name: "Папка Работа: Развернуть" }).getAttribute("aria-description"))
    .toBe("Здесь текущая папка. В 1 вложенной папке есть непрочитанные");
});

test("shows folder rules, colors and icons in Russian", () => {
  const { container } = russian(<FolderSettings folders={[]} actions={{ limit: async () => null } as never} />);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  fireEvent.click(screen.getByRole("button", { name: "Управление папками" }));
  const rules = Array.from(container.querySelectorAll("fieldset label"), (node) => node.textContent!.trim());
  expect(rules).toEqual(["Контакты", "Не из контактов", "Боты", "Группы", "Каналы", "Кроме чатов без уведомлений", "Кроме прочитанных", "Кроме архивных"]);
});

test("words the storage settings lines that had no key", () => {
  const ru = makeTelegramTranslator("ru");
  expect([ru("Cache limit saved."), ru("Media cache cleared."), ru("Could not save the proxy."), ru("Go to {0}", ["Папки"])])
    .toEqual(["Лимит кэша сохранён.", "Кэш медиа очищен.", "Не удалось сохранить прокси.", "Открыть раздел: Папки"]);
  expect(ru("Cleanup finished. Telegram reports {0} still on disk.", ["1 МБ"])).toBe("Очистка завершена. По данным Telegram, на диске ещё 1 МБ.");
  expect(ru("{0} active · {1} paused · {2} completed", [1, 2, 3])).toBe("Активных: 1 · на паузе: 2 · завершено: 3");
  expect(["Red", "Orange", "Green", "Cyan", "Blue", "Purple", "Pink"].map((key) => ru(key)))
    .toEqual(["Красный", "Оранжевый", "Зелёный", "Бирюзовый", "Синий", "Фиолетовый", "Розовый"]);
  expect(["Unmuted", "Setup", "Cat", "Crown", "Home", "Like", "Light", "Study"].map((key) => ru(key)))
    .toEqual(["С уведомлениями", "Настройка", "Кот", "Корона", "Дом", "Лайк", "Лампочка", "Учёба"]);
  expect([ru("Include"), ru("Folder order"), ru("Search downloads"), ru("Server"), ru("Load shareable chats")])
    .toEqual(["Включить", "Порядок папок", "Найти", "Сервер", "Выбрать чаты для ссылки"]);
});

// «Active» общий с фильтром загрузок («Активные»); у одного бота нужна своя подпись.
test("says in the singular that the business bot is active", async () => {
  russian(<ChatBusinessBot id="-42" actions={{ load: async () => ({ botId: "7", paused: false, canReply: true }), change: async () => "saved" } as never} />);
  fireEvent.click(screen.getByRole("button", { name: "Доступ бизнес-ботов" }));
  expect(await screen.findByText(/· Активен$/)).toBeTruthy();
});
