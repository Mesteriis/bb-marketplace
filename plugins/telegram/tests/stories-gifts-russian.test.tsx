// @vitest-environment jsdom
// Истории, подарки и звёзды: целые фразы и один термин на понятие.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import ru from "../src/ui/i18n/ru.json";
import { fill } from "../src/ui/fill.tsx";
import { makeTelegramPlural, makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { StoryActivity } from "../src/ui/stories.tsx";

afterEach(cleanup);
const tr = makeTelegramTranslator("ru");

test("puts whole elements into a translated phrase", () => {
  const view = render(<p>{fill(tr("Send {0} to {1} for {2}?"), [<bdi key="a">Торт</bdi>, <bdi key="b">Анна</bdi>, "5 звёзд"])}</p>);
  expect(view.container.textContent).toBe("Отправить Торт — получатель: Анна — цена: 5 звёзд?");
  expect(view.container.querySelectorAll("bdi")).toHaveLength(2);
});

test.each([
  ["Close story", "Закрыть историю"],
  ["Previous story", "Предыдущая история"],
  ["Pause story timer", "Приостановить показ"],
  ["Save story audience", "Сохранить, кто увидит историю"],
  ["Report story", "Пожаловаться на историю"],
  ["Close gift", "Закрыть подарок"],
  ["Sold out", "Распродан"],
  ["Unpin gift", "Открепить подарок"],
  ["Hide from profile", "Скрыть из профиля"],
  ["Cancel renewal", "Отключить продление"],
  ["Spent", "Потрачено"],
  ["Viewed", "Просмотр"],
])("says what %s does", (english, russian) => {
  expect(tr(english)).toBe(russian);
});

test("calls a story «история», not «рассказ» or «статья»", () => {
  const wrong = Object.entries(ru as Record<string, string>).filter(([key, value]) => /stor(y|ies)/i.test(key) && /рассказ|стать[яию]|повест/i.test(value));
  expect(wrong).toEqual([]);
});

test("pins and unpins with one phrase per action", () => {
  expect([tr("Pin story from {0}", ["1 мая"]), tr("Unpin story from {0}", ["1 мая"]), tr("Move {0} up", [tr("story from {0}", ["1 мая"])])])
    .toEqual(["История от 1 мая: Закрепить", "История от 1 мая: Открепить", "Переместить историю от 1 мая вверх"]);
});

test("shows what each person did with a story in Russian, without a gendered verb", async () => {
  const rows = ["view", "reaction", "forward", "repost"].map((kind, index) => ({ key: kind, name: "Анна", date: 1700000000 + index, kind }));
  render(<TelegramLocaleProvider preference="ru"><StoryActivity load={async () => ({ rows, next: null }) as never} personal={false} pause={() => {}} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Показать реакции и просмотры" }));
  const list = await screen.findByRole("list", { name: "Кто смотрел и реагировал" });
  expect(Array.from(list.querySelectorAll("li")).map((row) => row.textContent?.split(" · ")[1]?.trim())).toEqual(["Просмотр", "Реакция", "Пересылка", "Репост"]);
});

test.each([[1, "Доплатить 1 звезду за улучшение подарка"], [2, "Доплатить 2 звезды за улучшение подарка"], [25, "Доплатить 25 звёзд за улучшение подарка"]])(
  "agrees the upgrade price with %s", (count, expected) => {
    expect(makeTelegramPlural("ru")(count, "Pay {0} Stars for the gift upgrade", "Pay {0} Stars for the gift upgrade", [count])).toBe(expected);
  });

test.each([
  ["Choose another recipient", "Выбрать другого получателя"],
  ["Gift notifications enabled.", "Уведомления о подарках включены."],
  ["Remove from album", "Убрать из альбома"],
  ["Back to album stories", "Назад к историям альбома"],
])("words %s", (english, russian) => {
  expect(tr(english)).toBe(russian);
});
