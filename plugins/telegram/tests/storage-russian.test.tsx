// @vitest-environment jsdom
// Настройки памяти, прокси, папок и загрузок: всё, что видит пользователь, — по-русски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { ChatBusinessBot } from "../src/ui/chat-business-bot.tsx";
import { AutomaticMediaSettings, ChatAutomaticMedia } from "../src/ui/automatic-media.tsx";
import { DownloadQueueDialog } from "../src/ui/download-queue.tsx";
import { NetworkUsageSettings } from "../src/ui/network-usage.tsx";
import { PrivacyExceptions } from "../src/ui/privacy-exceptions.tsx";
import { FolderGlyph } from "../src/ui/folder-glyph.tsx";
import { FolderNavigation, RecipientFolderSelect } from "../src/ui/folder-navigation.tsx";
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
  fireEvent.click(screen.getByRole("button", { name: "Сохранить настройки автозагрузки" }));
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
  russian(<ChatBusinessBot id="-42" actions={{ read: async () => ({ botId: "7", paused: false, canReply: true }), change: async () => "saved" } as never} />);
  fireEvent.click(screen.getByRole("button", { name: "Доступ бизнес-ботов" }));
  expect(await screen.findByText(/· Активен$/)).toBeTruthy();
});

// Подписи из констант стояли в разметке без перевода.
test("translates the automatic download group headings", () => {
  const limits = { photo: 1, video: 2, file: 3 };
  const { container } = russian(<AutomaticMediaSettings policy={{ private: limits, group: limits, channel: limits }} save={async (value) => value} />);
  expect(Array.from(container.querySelectorAll("legend"), (node) => node.textContent)).toEqual(["Личные чаты", "Группы", "Каналы"]);
});

test("translates the network usage rows that come from the server", async () => {
  const entries = [{ category: "Voice Note", connection: "Mobile data", sent: 1, received: 1 }, { category: "Messages and service data", connection: "Roaming", sent: 1, received: 1 }];
  const { container } = russian(<NetworkUsageSettings read={async () => ({ since: 100, entries })} reset={async () => true} />);
  open(container.querySelector("details")!);
  await screen.findByRole("table");
  expect(Array.from(container.querySelectorAll("tbody tr"), (row) => Array.from(row.children).slice(0, 2).map((cell) => cell.textContent)))
    .toEqual([["Голосовое сообщение", "Мобильная сеть"], ["Сообщения и служебные данные", "Роуминг"]]);
});

// Все типы fileType* из схемы TDLib в том виде, в каком их отдаёт адаптер.
test("has a Russian name for every network usage category and connection", () => {
  const ru = makeTelegramTranslator("ru");
  const names = ["Animation", "Audio", "Document", "Live Photo Video", "Notification Sound", "Photo", "Photo Story", "Profile Photo", "Secret", "Secret Thumbnail", "Secure",
    "Self Destructing Live Photo Video", "Self Destructing Photo", "Self Destructing Video", "Self Destructing Video Note", "Self Destructing Voice Note", "Sticker", "Thumbnail",
    "Unknown", "Video", "Video Note", "Video Story", "Voice Note", "Wallpaper", "Messages and service data", "Mobile data", "Roaming", "Other connection"];
  expect(names.filter((name) => ru(name) === name)).toEqual([]);
});

test("reads the download progress aloud as a Russian phrase", () => {
  russian(<DownloadQueueDialog actions={{} as never} subscribeToProgress={(listener) => { listener({ downloadedBytes: 1024, totalBytes: 2048 }); return () => {}; }} />);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toMatch(/^\S+ \S+ из \S+ \S+$/);
});

test("names the decision of each privacy exception in Russian", async () => {
  const page = { entries: [{ target: { kind: "person", id: "1" }, name: "Анна", decision: "allow" }, { target: { kind: "person", id: "2" }, name: "Борис", decision: "restrict" }], next: null, version: "v", editable: false };
  const { container } = russian(<PrivacyExceptions setting="phone" updated={() => {}} actions={{ load: async () => page } as never} />);
  open(container.querySelector("details")!);
  await screen.findByRole("list");
  expect(Array.from(container.querySelectorAll("li"), (node) => node.textContent)).toEqual(["Анна · Всегда разрешать", "Борис · Никогда не разрешать"]);
});

// Замечания ревью: подписи называют то, что делает кнопка или значок.
test("words the reviewed storage labels by their action", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Note", "Save chat download settings", "Save chat playback settings", "Save automatic playback", "Chat rules", "Add selected chats and folder",
    "Confirm proxy removal", "Largest chat caches", "Adding folder…", "The folder invitation changed. Paste the link again to review it."].map((key) => ru(key)))
    .toEqual(["Заметки", "Сохранить настройки автозагрузки", "Сохранить настройки автовоспроизведения", "Сохранить настройки автовоспроизведения", "Состав папки",
      "Добавить папку и выбранные чаты", "Удалить", "Самые большие кэши чатов", "Добавление папки…", "Приглашение в папку изменилось. Вставьте ссылку ещё раз, чтобы просмотреть её."]);
});

// Значок «С уведомлениями» был перечёркнутым колокольчиком — то есть «без уведомлений».
test("draws the unmuted folder with a bell that is not crossed out", () => {
  const { container } = render(<FolderGlyph icon="Unmuted" />);
  const classes = container.querySelector("svg")!.getAttribute("class")!.split(" ");
  expect([classes.includes("lucide-bell"), classes.includes("lucide-bell-off")]).toEqual([true, false]);
});

// На снимке подпись следующего лимита стояла вплотную за предыдущим полем: у лимитов чата не было раскладки общих настроек.
test("lays the limits of one chat out like the common ones", () => {
  const limits = { photo: 1, video: 2, file: 3 };
  const { container } = russian(<ChatAutomaticMedia value={limits} defaults={{ photo: 4, video: 5, file: 6 }} save={async (value) => value} />);
  expect(container.querySelectorAll("fieldset > .mtg-auto-media-limits > label")).toHaveLength(3);
});

// Четыре столбца таблицы сети должны помещаться в панель 360 px: заголовок столбца — одно короткое слово.
test("heads the network column with one short word", () => {
  expect(makeTelegramTranslator("ru")("Connection")).toBe("Сеть");
});

// Первый пункт выбора папки получателя приходил константой и стоял без перевода.
test.each([
  ["All chats", "Все чаты"],
  ["Current chat list", "Текущий список чатов"],
] as const)("translates the «%s» choice of the recipient folder", (label, expected) => {
  russian(<RecipientFolderSelect folders={[{ id: 1, title: "Работа" }]} select={() => {}} defaultLabel={label} />);
  expect(screen.getByRole<HTMLSelectElement>("combobox").options[0]!.textContent).toBe(expected);
});

// Типы данных сети названы в одном числе, как старые «Голосовое сообщение» и «Стикер».
test("names network data types in the singular", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Self Destructing Voice Note", "Self Destructing Video Note", "Self Destructing Photo", "Self Destructing Video", "Self Destructing Live Photo Video",
    "Live Photo Video", "Notification Sound", "Photo Story", "Video Story", "Thumbnail", "Secret", "Secret Thumbnail", "Secure", "Voice Note"].map((key) => ru(key)))
    .toEqual(["Исчезающее голосовое сообщение", "Исчезающее видеосообщение", "Исчезающее фото", "Исчезающее видео", "Исчезающее видео Live-фотографии",
      "Видео Live-фотографии", "Звук уведомления", "Фото в истории", "Видео в истории", "Миниатюра", "Файл секретного чата", "Миниатюра секретного чата", "Файл Telegram Passport", "Голосовое сообщение"]);
});
