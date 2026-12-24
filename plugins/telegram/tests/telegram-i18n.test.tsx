// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { TelegramStartup } from "../src/ui/telegram-startup.tsx";
import { makeTelegramTranslator, resolveTelegramLanguage, TelegramLocaleProvider, useTelegramLocale } from "../src/ui/i18n/index.tsx";
import { displayMessageText } from "../src/ui/i18n/message-labels.ts";
import russian from "../src/ui/i18n/ru.json";

afterEach(cleanup);

test("announces localized startup progress until the connection action is available", () => {
  const startup = (checking: boolean) => <TelegramLocaleProvider preference="ru">
    <TelegramStartup status={checking ? "Checking Telegram connection…" : undefined}>
      {!checking && <button type="button">Подключить Telegram</button>}
    </TelegramStartup>
  </TelegramLocaleProvider>;
  const view = render(startup(true));
  expect(screen.getByRole("status").textContent).toBe("Проверяем подключение…");
  expect(screen.queryByRole("button")).toBeNull();
  view.rerender(startup(false));
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByRole("button", { name: "Подключить Telegram" })).toBeTruthy();
});

test("follows the first supported system language and honors an explicit override", () => {
  expect(resolveTelegramLanguage("auto", ["es-ES", "ru-RU", "en"])).toBe("ru");
  expect(resolveTelegramLanguage("auto", ["en-GB", "ru"])).toBe("en");
  expect(resolveTelegramLanguage("auto", ["es-ES"], "en")).toBe("en");
  expect(resolveTelegramLanguage("auto", ["en-GB"], "ru-RU")).toBe("ru");
  expect(resolveTelegramLanguage("en", ["ru-RU"], "ru")).toBe("en");
  expect(resolveTelegramLanguage("ru", ["en-GB"])).toBe("ru");
});

test("updates automatic mode when the BB shell language changes", async () => {
  function Sample() {
    const { locale, t } = useTelegramLocale();
    return <p lang={locale}>{t("Chat details")}</p>;
  }
  const root = document.documentElement;
  const previous = root.getAttribute("lang");
  try {
    root.lang = "en";
    const view = render(<TelegramLocaleProvider preference="auto"><Sample /></TelegramLocaleProvider>);
    expect(screen.getByText("Chat details")).toHaveProperty("lang", "en");
    root.lang = "ru";
    expect(await screen.findByText("Сведения о чате")).toHaveProperty("lang", "ru");
    view.rerender(<TelegramLocaleProvider preference="en"><Sample /></TelegramLocaleProvider>);
    expect(screen.getByText("Chat details")).toHaveProperty("lang", "en");
  } finally {
    if (previous === null) root.removeAttribute("lang");
    else root.setAttribute("lang", previous);
  }
});

test("switches interface language without losing the open chat, draft or message text", async () => {
  const chat = { id: "42", name: "Translations fixture", initials: "TF", color: "#246dbd", subtitle: "Direct message", messages: [] };
  const live = {
    chats: [chat], folders: [], list: "main" as const, selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadHistory: async () => ({ before: null, messages: [{ id: "25", author: "Fixture", text: "Close", time: "10:00" }] }),
  };
  const view = render(<TelegramLocaleProvider preference="en"><TelegramPage live={live} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Translations fixture/ }));
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Write a message" });
  fireEvent.change(draft, { target: { value: "Save" } });
  await screen.findByText("Close", { exact: true });
  view.rerender(<TelegramLocaleProvider preference="ru"><TelegramPage live={live} /></TelegramLocaleProvider>);
  expect(screen.getByRole("heading", { name: chat.name })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Написать сообщение" })).toBe(draft);
  expect(draft.value).toBe("Save");
  await waitFor(() => expect(screen.getByText("Close", { exact: true })).toBeTruthy());
});

test("translates generated labels while preserving Telegram text and template values", () => {
  const t = makeTelegramTranslator("ru");
  const message = { id: "50", author: "Fixture", text: "Photo", time: "10:00" };
  expect(displayMessageText(message, t)).toBe("Photo");
  expect(displayMessageText({ ...message, textIsLabel: true }, t)).toBe("Фото");
  expect(displayMessageText({ ...message, service: true, text: "Chat renamed to “Archive”" }, t)).toBe("Чат переименован в «Archive»");
  expect(t("Forward {0} messages", [4])).toBe("Переслать сообщения (4)");
  expect(makeTelegramTranslator("en")("Forward {0} messages", [4])).toBe("Forward 4 messages");
});

test("retains every interpolation field in the Russian catalogue", () => {
  const placeholders = (value: string) => Array.from(value.matchAll(/\{\d+\}/g), ([placeholder]) => placeholder).sort().join(" ");
  expect(Object.entries(russian).filter(([source, translated]) => !translated.trim()
    || placeholders(source) !== placeholders(translated))).toEqual([]);
});

test("covers literal UI translation keys in the client source", () => {
  const directory = resolve("src/ui");
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx"))
    .map((name) => join(directory, name));
  files.push(resolve("app.tsx"));
  const missing = new Set<string>();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
    function walk(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "tr") {
        const argument = node.arguments[0];
        if (argument && ts.isStringLiteral(argument)) {
          const key = argument.text.trim().replace(/\s+/g, " ");
          if (/[A-Za-z]{2}/.test(key) && !Object.hasOwn(russian, key)) missing.add(key);
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
  }
  expect([...missing]).toEqual([]);
});

// Подписи, видимые в обычной работе: термины как в русском Telegram, на кнопках — действие без точки.
test("names everyday actions the way the Russian Telegram does", () => {
  expect(Object.keys(russian)).toHaveLength(6063);
  const tr = makeTelegramTranslator("ru");
  expect([tr("Retry send"), tr("Pin in chat"), tr("Unpin all messages"), tr("Jump to unread"), tr("Scheduled messages"),
    tr("Send silently"), tr("Choose photo"), tr("Dismiss"), tr("Sent"), tr("Read"), tr("Quiz"), tr("chat"), tr("Close media")])
    .toEqual(["Повторить отправку", "Закрепить в чате", "Открепить все сообщения", "К непрочитанным", "Отложенные сообщения",
      "Отправить без звука", "Выбрать фото", "Скрыть", "Отправлено", "Прочитано", "Викторина", "чат", "Закрыть медиа"]);
  expect([tr("Forward {0} messages", [4]), tr("{0} Stars per message", [5]), tr("Replying to {0}{1}", ["Anna", ""])])
    .toEqual(["Переслать сообщения (4)", "Звёзд за сообщение: 5", "Ответ для Anna"]);
});

// Фраза с именем или вариантом переводится целиком, а одинаковые на вид кнопки называются по-разному.
test("translates whole sentences and keeps two save buttons apart", () => {
  const tr = makeTelegramTranslator("ru");
  expect(tr("Unpin all messages in “{0}”?", ["Fixture"])).toBe("Открепить все сообщения в «Fixture»?");
  expect([tr("Send document album"), tr("Schedule document album"), tr("Send audio album"), tr("Schedule audio album")])
    .toEqual(["Отправить альбом документов", "Отправить альбом документов позже", "Отправить аудиоальбом", "Отправить аудиоальбом позже"]);
  expect([tr("Save notification preview"), tr("Save notification sound")]).toEqual(["Сохранить показ текста", "Сохранить звук"]);
});

// Один термин — один перевод во всём словаре, как в официальном русском Telegram.
test("uses the official Russian terms for stickers, drafts, media, votes and places", () => {
  const banned = /буст|наклей|наклеек|СМИ|жив(ая|ой|ые|ых|ую) фот|местополож|месторасполож/i;
  expect(Object.values(russian).filter((value) => banned.test(value))).toEqual([]);
  // «проект» остаётся только за проектом BB.
  expect(Object.entries(russian).filter(([, value]) => /проект/i.test(value)).map(([key]) => key))
    .toEqual(["Project", "Select a project"]);
  const tr = makeTelegramTranslator("ru");
  expect([tr("Sticker pack"), tr("Telegram link draft"), tr("Paid media"), tr("Loading boosts…"), tr("Live photo"), tr("Add location"),
    tr("Send when online"), tr("Pin and notify"), tr("End poll")])
    .toEqual(["Набор стикеров", "Черновик из ссылки Telegram", "Платные медиа", "Загрузка голосов…", "Live-фотография",
      "Добавить геопозицию", "Когда будет в сети", "Закрепить и уведомить", "Остановить опрос"]);
});

// Переписка: соседние кнопки «Сохранить» различаются, термины те же, что в официальном клиенте.
test("names the conversation's actions and terms consistently", () => {
  const tr = makeTelegramTranslator("ru");
  expect([tr("Save mention notifications"), tr("Save pin notifications"), tr("Save story notifications"), tr("Save story author setting"),
    tr("Save story notification sound")]).toEqual(["Сохранить уведомления об упоминаниях", "Сохранить уведомления о закреплении", "Сохранить уведомления об историях", "Сохранить показ автора", "Сохранить звук историй"]);
  expect([tr("Instant View"), tr("Could not open Instant View."), tr("Live location"), tr("Live photo upload"), tr("Edit checklist"),
    tr("Who viewed this message"), tr("Close viewers"), tr("Stars reaction"), tr("Shuffle"), tr("Retry photo")])
    .toEqual(["Быстрый просмотр", "Не удалось открыть быстрый просмотр.", "Трансляция геопозиции", "Загрузка Live-фотографии", "Изменить список задач",
      "Кто прочитал сообщение", "Закрыть список прочитавших", "Платная реакция", "Случайный порядок", "Загрузить фото снова"]);
  expect(Object.values(russian).filter((value) => /жив(ое|ого|ому) фото|мгновенн|избирател/i.test(value))).toEqual([]);
});

// Списки, поиск и отложенные: действия названы действиями, «закрепить» и «открепить» не машинные.
test("names list, search and saved actions in Russian", () => {
  const tr = makeTelegramTranslator("ru");
  expect([tr("Pin"), tr("Unpin"), tr("Move pin up"), tr("Recent chats"), tr("Open original chat"), tr("Load more matches"), tr("Refresh comments")])
    .toEqual(["Закрепить", "Открепить", "Поднять закреплённый", "Недавние чаты", "Открыть исходный чат", "Загрузить ещё совпадения", "Обновить комментарии"]);
  // Слова «предыдущие» и «следующие» подставляются в фразы о сообщениях.
  expect([tr("Load {0} messages", [tr("earlier")]), tr("Loading {0} messages…", [tr("newer")]), tr("No {0} messages", [tr("earlier")])])
    .toEqual(["Загрузить предыдущие сообщения", "Загружаются следующие сообщения…", "Это все предыдущие сообщения"]);
  expect(Object.values(russian).filter((value) => /матч|раскрутить|пин-код|заколоч|засекли/i.test(value))).toEqual([]);
});

// Поле ввода: быстрые ответы — не «ярлыки», записи — голосовое и видеосообщение.
test("names composer tools in Russian", () => {
  const tr = makeTelegramTranslator("ru");
  expect([tr("Delete shortcut"), tr("Retry shortcut"), tr("Record voice"), tr("Record video note"), tr("Rotate left"), tr("Trim GIF"), tr("Serif"), tr("Merge right")])
    .toEqual(["Удалить быстрый ответ", "Повторить загрузку", "Записать голосовое", "Записать видеосообщение", "Повернуть влево", "Обрезать GIF", "С засечками", "Объединить вправо"]);
  // Подпись говорит, что разблокирует отправку: добавление текста тут не поможет.
  expect(tr("Choose an album caption to send this album.")).toBe("Чтобы отправить этот альбом, отключите «Отдельные подписи».");
  expect(Object.values(russian).filter((value) => /инсульт|растение|урожай|видеозапис|Моционн|Zoom (в|Out)/i.test(value))).toEqual([]);
});

// Сведения о чате, контакты и темы: кнопка называется по тому, что она делает.
test("names chat details, contact and topic actions in Russian", () => {
  const tr = makeTelegramTranslator("ru");
  expect([tr("Upgrade to supergroup"), tr("Confirm leave"), tr("Report chat"), tr("Discard wallpaper"), tr("Retry more topics"), tr("Mark {0} as read", ["A"]),
    tr("Close topic"), tr("Unpin topic"), tr("Manage boost slots")])
    .toEqual(["Сделать супергруппой", "Выйти", "Пожаловаться на чат", "Не применять обои", "Загрузить темы снова", "Отметить как прочитанное: A",
      "Закрыть тему", "Открепить тему", "Распределить голоса"]);
  // Как в официальном клиенте: реклама, а не «спонсорские сообщения».
  expect(tr("Disable sponsored messages")).toBe("Отключить рекламные сообщения");
  expect(Object.values(russian).filter((value) => /Марк |Пиннес|импульс|обои.*preview|спонсор/i.test(value))).toEqual([]);
});
