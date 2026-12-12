// «Личные финансы» against the real server: operations of all owner accounts with filters, a batch label, a business
// spend on a personal card turned into an expense, a rule made from an operation and applied to the past, an unsafe
// expression refused, the month's totals for Spain and Russia apart, and the categories. 1440 and 390 px, light and
// dark. Run with the native-workspace stand variables (tests/native-workspace/README.md); LEDGER_PERSONAL_SHOTS saves
// screenshots into that directory.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_PERSONAL_SHOTS;
const nb = " ";
const allowedFontSizes = [11, 12, 13, 15, 20, 22];

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const personal = await call("accounts.create", {
    bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
  });
  const rub = await call("accounts.create", {
    bank: "Т-Банк", holder: "Синтетический Владелец", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
    requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
      inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
  });
  const load = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await load(personal.id, [
    "m1,2026-11-02,-42.50,EUR,Pago con tarjeta · MERCADONA SINTESIS · Tarjeta •• 1111",
    "m2,2026-11-09,-18.20,EUR,Pago con tarjeta · MERCADONA SINTESIS · Tarjeta •• 1111",
    "m3,2026-11-16,-25.00,EUR,Pago con tarjeta · MERCADONA SINTESIS · Tarjeta •• 1111",
    "b1,2026-11-07,-60.50,EUR,Pago con tarjeta · AMAZON BUSINESS EU · Tarjeta •• 1111",
    "r1,2026-11-10,12.50,EUR,Devolución · MERCADONA SINTESIS",
    "c1,2026-10-12,-30.00,EUR,Pago con tarjeta · Café Síntesis · Tarjeta •• 1111",
    "s1,2026-11-25,2500.00,EUR,Nómina sintética",
    `l1,2026-10-01,-5.00,EUR,Pago con tarjeta · ${"DESCRIPCION LARGA SINTETICA ".repeat(140)}`,
  ]);
  await load(rub.id, ["t1,2026-11-06,-1500.00,RUB,Пятёрочка синтетика", "t2,2026-11-12,-990.00,RUB,Связь синтетика"]);
  return { personal: personal.id, rub: rub.id };
}

test("личные финансы: операции, разметка пачкой, расход, правило, итоги, категории", { timeout: 240_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  // A stored rule that passes the schema but does not build (e.g. from an edited database): listed apart, deletable.
  bb.storage.database().prepare("INSERT INTO ledger_personal_rules (id, position, body, applied) VALUES (?, 9, ?, NULL)")
    .run("9a6b8a3e-6f0c-4d8a-9a51-000000000099", JSON.stringify({ id: "9a6b8a3e-6f0c-4d8a-9a51-000000000099",
      match: { kind: "pattern", text: "a|" }, action: { category: "groceries" } }));
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Личные финансы");
  await sectionShown(page, "Личные финансы");
  const table = body.getByRole("table", { name: "Операции всех счетов" });
  await table.waitFor();
  const rowsOf = locator => locator.locator("tbody tr:not(.ledger-table-detail)").evaluateAll(rows => rows
    .map(row => [...row.cells].map(cell => cell.innerText.trim())));
  const rows = await rowsOf(table);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows[0].slice(1, 7), ["25.11.2026", "BBVA •• 1332", "Nómina sintética", `2${nb}500,00${nb}€`,
    "Личное\nпо умолчанию", "Без категории"]);

  async function shoot(name) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(sizes => {
        const node = document.querySelector(".ledger-personal");
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, allowedFontSizes);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `personal-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });
  await shoot("operations");
  // A 4 KB description stays within two lines; sphere and category break between words only.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const facts = await table.evaluate(node => {
      const long = [...node.querySelectorAll(".ledger-personal-clamp")].find(item => item.textContent.length > 1000);
      const words = [...node.querySelectorAll(".ledger-personal-words > span, span.ledger-personal-words:not(:has(span))")].map(item => {
        const range = document.createRange();
        range.selectNodeContents(item);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        return { text: item.textContent, lines, words: item.textContent.split(" ").length };
      });
      return { height: long.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(long).lineHeight),
        broken: words.filter(item => item.lines > item.words) };
    });
    assert.ok(facts.height <= facts.lineHeight * 2 + 1, `описание выше двух строк · ${width}: ${facts.height}`);
    assert.deepEqual(facts.broken, [], `слово разорвано · ${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Filters: Russia only, then search.
  const filters = body.getByRole("search", { name: "Фильтры операций" });
  await filters.getByRole("combobox", { name: "Страна" }).selectOption("RU");
  await body.getByText("Страница 1 из 1 · операций: 2", { exact: true }).waitFor();
  await filters.getByRole("button", { name: "Сбросить фильтры" }).click();
  await filters.getByRole("searchbox", { name: "Поиск по описанию" }).fill("mercadona");
  await filters.getByRole("button", { name: "Найти" }).click();
  await body.getByText("Страница 1 из 1 · операций: 4", { exact: true }).waitFor();

  // Two purchases in one batch.
  await table.getByRole("checkbox", { name: /^Выбрать операцию 02\.11\.2026/u }).check();
  await table.getByRole("checkbox", { name: /^Выбрать операцию 09\.11\.2026/u }).check();
  const batch = body.getByRole("region", { name: "Разметка выбранных" });
  await batch.getByText("Выбрано: 2", { exact: true }).waitFor();
  await batch.getByRole("combobox", { name: "Категория" }).selectOption("groceries");
  await shoot("batch");
  await batch.getByRole("button", { name: "Разметить выбранные" }).click();
  await body.getByText("Изменено операций: 2.", { exact: true }).waitFor();
  assert.deepEqual((await rowsOf(table)).filter(row => row[6] === "Продукты").map(row => row[1]), ["09.11.2026", "02.11.2026"]);

  // A business spend on the personal card: Autónomo, then an expense linked as «Потрачено».
  await filters.getByRole("button", { name: "Сбросить фильтры" }).click();
  await table.getByRole("button", { name: /^Разметить операцию 07\.11\.2026/u }).click();
  let panel = table.getByRole("group", { name: "Разметка операции" });
  await panel.getByRole("combobox", { name: "Сфера" }).selectOption("business");
  await panel.getByRole("combobox", { name: "Категория" }).selectOption("business-costs");
  await panel.getByRole("button", { name: "Сохранить" }).click();
  await panel.waitFor({ state: "detached" });
  await table.getByRole("button", { name: /^Разметить операцию 07\.11\.2026/u }).click();
  panel = table.getByRole("group", { name: "Разметка операции" });
  await panel.getByRole("button", { name: "Создать расход" }).click();
  assert.equal(await panel.getByRole("textbox", { name: "Поставщик" }).inputValue(), "AMAZON BUSINESS EU");
  await panel.getByRole("combobox", { name: "Вид расхода" }).selectOption("equipment");
  await shoot("expense");
  await panel.getByRole("button", { name: "Создать и связать" }).click();
  await table.getByText(/^Расход: bank-[0-9a-f]{24}$/u).waitFor();

  // A rule from an operation, applied to the past: the purchase left unlabelled and the refund (it lowers «Продукты»).
  await table.getByRole("button", { name: /^Разметить операцию 16\.11\.2026/u }).click();
  await table.getByRole("button", { name: "Создать правило из этой операции" }).click();
  const form = body.getByRole("form", { name: "Правило разметки" });
  assert.equal(await form.getByRole("textbox", { name: "Подстрока" }).inputValue(), "MERCADONA SINTESIS");
  await form.getByRole("combobox", { name: "Поставить категорию" }).selectOption("groceries");
  await form.getByRole("button", { name: "Сохранить правило" }).click();
  const rules = body.getByRole("table", { name: "Правила разметки" });
  await rules.getByText("Содержит «MERCADONA SINTESIS»", { exact: true }).waitFor();
  await rules.getByRole("button", { name: "Применить к прошлым" }).click();
  const preview = rules.getByRole("group", { name: "Предпросмотр правила" });
  await preview.getByText("Изменится операций: 2", { exact: true }).waitFor();
  await shoot("rules");
  await preview.getByRole("button", { name: "Применить к 2" }).click();
  await body.getByText("Правило применено: 2.", { exact: true }).waitFor();
  // The wide dashboard, W7: on a wide pane the rule's form stands in the column «Выбранное правило», not under the row.
  await page.setViewportSize({ width: 2560, height: 1200 });
  const ruleColumn = body.getByRole("complementary", { name: "Выбранное правило" });
  await ruleColumn.getByText(/^Нажмите «Изменить» или «Применить к прошлым»/u).waitFor();
  await rules.getByRole("button", { name: "Изменить", exact: true }).click();
  await ruleColumn.getByRole("region", { name: "Правило № 1" }).getByRole("form", { name: "Правило разметки" }).waitFor();
  assert.equal(await rules.locator("tr.ledger-table-detail").count(), 0, "правило: таблица не раскрыта");
  await ruleColumn.getByRole("button", { name: "Отмена" }).click();
  await ruleColumn.getByText(/^Нажмите «Изменить» или «Применить к прошлым»/u).waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });

  // A pattern with an empty variant is named before it is sent; regular expressions are not offered.
  await body.getByRole("button", { name: "Новое правило" }).click();
  const evil = body.getByRole("form", { name: "Правило разметки" });
  assert.deepEqual(await evil.getByRole("combobox", { name: "Условие" }).locator("option").allTextContents(),
    ["Описание содержит", "Шаблон"]);
  await evil.getByRole("combobox", { name: "Условие" }).selectOption("pattern");
  await evil.getByRole("textbox", { name: "Шаблон" }).fill("lidl||aldi");
  await evil.getByRole("combobox", { name: "Поставить категорию" }).selectOption("groceries");
  await evil.getByRole("button", { name: "Сохранить правило" }).click();
  await evil.getByText("Каждый вариант шаблона должен содержать текст, а не только «*».", { exact: true }).waitFor();
  await evil.getByRole("button", { name: "Отмена" }).click();

  // The month's totals: Spain and Russia apart; the refund lowers «Продукты», the business spend is not personal.
  await body.getByRole("tab", { name: "Итоги" }).click();
  await body.getByRole("group", { name: "Расчётный месяц" }).getByRole("button", { name: "Предыдущий месяц" }).click();
  await body.getByText(/^Итоги за ноябрь 2026/u).waitFor();
  const spain = body.getByRole("region", { name: "Итоги: Испания" });
  const russia = body.getByRole("region", { name: "Итоги: Россия" });
  await spain.getByRole("table", { name: "Категории · EUR" }).waitFor();
  assert.deepEqual((await rowsOf(spain.getByRole("table", { name: "Категории · EUR" }))).filter(row => row.length > 1), [
    ["Продукты", `73,20${nb}€`, `54,7${nb}%`], ["Бизнес-расходы", `60,50${nb}€`, `45,3${nb}%`],
    ["Без категории", `2${nb}500,00${nb}€`, `100${nb}%`],
  ]);
  assert.deepEqual((await rowsOf(spain.getByRole("table", { name: "Сферы · EUR" }))), [
    ["Личное", `2${nb}500,00${nb}€`, `73,20${nb}€`, `2${nb}426,80${nb}€`],
    ["Autónomo", `0,00${nb}€`, `60,50${nb}€`, `−60,50${nb}€`],
  ]);
  await russia.getByText(`2${nb}490,00${nb}₽`).first().waitFor();
  await shoot("summary");

  // Categories: an own one is added, a starting one hidden.
  await body.getByRole("tab", { name: "Категории" }).click();
  const create = body.getByRole("form", { name: "Новая категория" });
  await create.getByRole("textbox", { name: "Новая категория" }).fill("Кошка");
  await create.getByRole("button", { name: "Добавить" }).click();
  const categories = body.getByRole("table", { name: "Категории" });
  await categories.getByRole("cell", { name: "Кошка", exact: true }).waitFor();
  await categories.getByRole("button", { name: "Скрыть «Наличные»" }).click();
  await categories.getByRole("button", { name: "Показать «Наличные»" }).waitFor();
  await shoot("categories");

  // Removing the rule returns its operations to the defaults, after the owner sees how many.
  await body.getByRole("tab", { name: "Правила" }).click();
  await body.getByRole("table", { name: "Правила разметки" }).getByRole("button", { name: "Удалить" }).click();
  const dialog = page.getByRole("dialog", { name: "Удалить правило?" });
  await dialog.getByText(/изменится сфера или категория: 2\./u).waitFor();
  await shoot("rule-delete");
  await dialog.getByRole("button", { name: "Удалить и пересчитать" }).click();
  await body.getByText("Разметка пересчитана: 2.", { exact: true }).waitFor();
  await body.getByText("Правил пока нет.", { exact: true }).waitFor();
  await body.getByRole("button", { name: "Удалить неисправное правило «a|»" }).click();
  await body.getByRole("status", { name: "Неисправные правила" }).waitFor({ state: "detached" });

  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W6). On a wide pane the opened operation
  // stands in a 460 px column 14 px from the table and on its level; the table does not unfold, the row is marked.
  await body.getByRole("tab", { name: "Операции", exact: true }).click();
  await page.setViewportSize({ width: 2560, height: 1200 });
  const wideTable = body.getByRole("table", { name: "Операции всех счетов" });
  const column = body.getByRole("complementary", { name: "Выбранная операция" });
  await column.getByText("Нажмите «Разметить» в строке операции: здесь встанут её сфера, категория и действия.", { exact: true }).waitFor();
  // W8: «Подписки» stand beside in a short form. The seed has no repeated charge: nothing is expected, said in words.
  const subscriptionsNear = body.getByRole("complementary", { name: "Соседние разделы" }).getByRole("region", { name: "Рядом: Подписки" });
  await subscriptionsNear.locator(".ledger-near-value").waitFor();
  assert.equal(await subscriptionsNear.locator(".ledger-near-value").textContent(), "—");
  assert.match(await subscriptionsNear.locator(".ledger-near-note").textContent(), /^Списаний по подпискам до \d{2}\.\d{2}\.\d{4} не ожидается\.$/u);
  const salary = wideTable.getByRole("button", { name: /^Разметить операцию 25\.11\.2026/u });
  await salary.click();
  const opened = column.getByRole("group", { name: "Разметка операции" });
  await opened.getByText("Nómina sintética", { exact: true }).waitFor();
  const placed = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const [centre, side] = [".ledger-detail-centre", ".ledger-detail-column"].map(box);
    return { side: Math.round(side.width), gap: Math.round(side.left - centre.right), level: Math.round(side.top - centre.top),
      unfolded: document.querySelectorAll(".ledger-personal tr.ledger-table-detail").length,
      marked: [...document.querySelectorAll(".ledger-personal tbody tr")].filter(row => getComputedStyle(row).boxShadow !== "none").map(row => row.cells[1].textContent),
      scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  assert.deepEqual(await placed(), { side: 460, gap: 14, level: 0, unfolded: 0, marked: ["25.11.2026"], scroll: true });
  assert.equal(await column.getByText(/^Нажмите «Разметить»/u).count(), 0, "подсказка уходит, когда строка открыта");
  // W7: the card carries the operation's own name, and the announcement says whose card opened.
  await column.getByRole("region", { name: "25.11.2026 · Nómina sintética" }).getByRole("heading", { name: "25.11.2026 · Nómina sintética" }).waitFor();
  assert.equal(await column.getByRole("status").textContent(), "25.11.2026 · Nómina sintética: открыто в колонке справа от таблицы.");
  // The pointer leaves the focus on the button it pressed.
  assert.equal(await salary.evaluate(node => node === document.activeElement), true, "мышь: фокус остался на кнопке");
  // The keyboard: a row opened with Enter takes the focus to its card, Tab goes on into the form; Escape gives the focus
  // back to the button and the card stays; closing it from the button leaves the focus there.
  await salary.click();
  await column.getByText(/^Нажмите «Разметить»/u).waitFor();
  await salary.focus();
  await page.keyboard.press("Enter");
  const focused = () => page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.getAttribute("aria-label")]);
  await column.getByRole("region", { name: "25.11.2026 · Nómina sintética" }).waitFor();
  assert.deepEqual(await focused(), ["SECTION", "25.11.2026 · Nómina sintética"]);
  await page.keyboard.press("Tab");
  assert.deepEqual(await page.evaluate(() => [document.activeElement?.tagName, document.activeElement?.closest(".ledger-detail-card") !== null]), ["SELECT", true]);
  await page.keyboard.press("Escape");
  assert.equal(await salary.evaluate(node => node === document.activeElement), true, "Escape возвращает фокус кнопке");
  await column.getByRole("region", { name: "25.11.2026 · Nómina sintética" }).waitFor();
  if (shots) await page.screenshot({ path: resolve(shots, "personal-operations-2560.png") });
  // Review of W6: on a wide screen the centre is not a scroll area of its own — what the page pins (the bar of the
  // chosen operations) stays pinned to the page.
  const centreScroll = () => page.evaluate(() => { const style = getComputedStyle(document.querySelector(".ledger-detail-centre")); return [style.overflowX, style.overflowY]; });
  assert.deepEqual(await centreScroll(), ["visible", "visible"]);
  // Review of W6: the operations read again with the row open (a filter changed) — the row stays in the column, the
  // table does not unfold.
  await body.getByRole("search", { name: "Фильтры операций" }).getByRole("combobox", { name: "Страна" }).selectOption({ label: "Испания" });
  await wideTable.getByText("Связь синтетика", { exact: true }).waitFor({ state: "detached" });
  await opened.getByText("Nómina sintética", { exact: true }).waitFor();
  assert.equal((await placed()).unfolded, 0, "после перечитывания строка осталась в колонке");
  // A half-filled form keeps its place while the pane is resized across the border: nothing typed is thrown away.
  await opened.getByRole("combobox", { name: "Категория" }).selectOption("groceries");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(200);
  assert.equal(await opened.getByRole("combobox", { name: "Категория" }).inputValue(), "groceries");
  assert.equal((await centreScroll())[0], "auto", "удержанная колонка: таблица прокручивается в центре");
  // The table that no longer fits beside the column scrolls inside the centre and does not run under the column.
  assert.deepEqual(await page.evaluate(() => {
    const [table, centre, side] = [".ledger-personal .ledger-data-table", ".ledger-detail-centre", ".ledger-detail-column"].map(selector => document.querySelector(selector));
    return [centre.scrollWidth > centre.clientWidth, Math.round(centre.getBoundingClientRect().right) <= Math.round(side.getBoundingClientRect().left), table.getBoundingClientRect().width > centre.clientWidth];
  }), [true, true, true]);
  // Closed and opened again on the narrow pane, the row unfolds in the table and there is no column.
  await salary.click();
  await column.waitFor({ state: "detached" });
  await salary.click();
  await wideTable.locator("tr.ledger-table-detail").getByRole("group", { name: "Разметка операции" }).waitFor();
  assert.equal(await column.count(), 0);
  assert.deepEqual(errors, []);
});
