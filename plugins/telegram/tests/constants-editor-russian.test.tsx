// @vitest-environment jsdom
// Редактор сообщения с оформлением: названия блоков, стилей и предпросмотров шли из констант по-английски.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { makeTelegramTranslator, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { RichMessageComposer } from "../src/ui/rich-message-composer.tsx";

afterEach(cleanup);
const show = () => render(<TelegramLocaleProvider preference="ru"><RichMessageComposer load={async () => ({ text: 100, blocks: 16, columns: 3, media: 2 })} send={async () => "sent" as never} disabled={false} scheduled={false} /></TelegramLocaleProvider>);

test("names block types, text styles and table switches in Russian", async () => {
  show();
  const type = (await screen.findAllByRole<HTMLSelectElement>("combobox"))[0]!;
  expect(Array.from(type.options, (option) => option.textContent).slice(0, 6)).toEqual(["Абзац", "Заголовок", "Цитата", "Блок цитаты", "Раскрывающаяся цитата", "Код"]);
  fireEvent.change(type, { target: { value: "table" } });
  for (const name of ["Показывать границы", "Чередовать цвет строк", "Компактные ячейки"]) expect(screen.getByRole("checkbox", { name })).toBeTruthy();
});

test("has Russian names for styles, button kinds and previews", () => {
  const ru = makeTelegramTranslator("ru");
  expect(["Highlight", "Subscript", "Superscript", "Primary", "Danger", "Success", "Plain link"].map((key) => ru(key)))
    .toEqual(["Выделение цветом", "Подстрочный", "Надстрочный", "Основная", "Опасная", "Успех", "Ссылка"]);
  expect([ru("{0} preview", ["Абзац"]), ru("Button {0} label preview", [1]), ru("Block {0} table caption preview", [2]), ru("Quote paragraph {0} preview", [3]), ru("Block {0} attribution preview", [4]),
    ru("Inline button {0} label preview", [5]), ru("Formatted {0} preview", ["подпись к альбому"]), ru("Formatted edit preview")])
    .toEqual(["Предпросмотр: Абзац", "Предпросмотр подписи кнопки 1", "Предпросмотр подписи таблицы в блоке 2", "Предпросмотр абзаца цитаты 3", "Предпросмотр автора цитаты в блоке 4",
      "Предпросмотр подписи встроенной кнопки 5", "Предпросмотр с оформлением: подпись к альбому", "Предпросмотр правки с оформлением"]);
});

// Меню по «/» показывает русские названия — по ним же и должно искать; английские остаются запасными.
async function slash(typed: string) {
  show();
  const editor = (await screen.findAllByRole<HTMLTextAreaElement>("textbox"))[0]!;
  fireEvent.change(editor, { target: { value: typed } });
  return screen.queryAllByRole("option").filter((option) => option.tagName === "BUTTON").map((option) => option.textContent);
}

test.each([
  ["/заг", ["Заголовок"]],
  ["/ЗАГ", ["Заголовок"]],
  ["/hea", ["Заголовок"]],
  ["/таб", ["Таблица"]],
])("finds a block by %s", async (typed, found) => {
  expect(await slash(typed)).toEqual(found);
});

// Совпадение с начала слова: «ц» внутри «Абзац» не считается.
test("finds every quote block by its Russian first letter", async () => {
  expect(await slash("/ц")).toEqual(["Цитата", "Блок цитаты", "Раскрывающаяся цитата"]);
});

test.each(["/xyz", "/ыыы"])("shows the empty menu for %s", async (typed) => {
  expect(await slash(typed)).toEqual([]);
  expect(screen.getByRole("status").textContent).toBe("Подходящих блоков нет.");
});

test("offers the whole list for a bare slash", async () => {
  expect((await slash("/")).length).toBeGreaterThan(10);
});

test.each(["сло/во", "wo/rd", "/1", "/заг\nстрока"])("does not open the menu for %j", async (typed) => {
  expect(await slash(typed)).toEqual([]);
  expect(screen.queryByRole("status")).toBeNull();
});
