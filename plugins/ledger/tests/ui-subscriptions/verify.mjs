// «Подписки» against the real server: found subscriptions of Spain and Russia apart, the next 30 days by currency and
// sphere, a price rise, the card with its charges and prices, a sphere change that relabels nothing until «Применить к
// её операциям», «Это не подписка», «Отменена», and a manual subscription found from an operation. 1440 and 390 px,
// light and dark. Run with the native-workspace stand variables (tests/native-workspace/README.md);
// LEDGER_SUBSCRIPTIONS_SHOTS saves screenshots into that directory.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_SUBSCRIPTIONS_SHOTS;
const nb = "\u00a0";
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
  const months = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  await load(personal.id, [
    ...months.map((month, index) => `ai${index},${month}-1${index % 3 + 2},${index < 3 ? "-20.00" : "-22.00"},EUR,Pago con tarjeta · SYNTHETIC AI LABS · Tarjeta •• 1111`),
    ...months.map((month, index) => `pro${index},${month}-08,-200.00,EUR,Pago con tarjeta · SYNTHETIC AI LABS · Tarjeta •• 1111`),
    ...months.slice(2).map((month, index) => `st${index},${month}-05,-9.99,EUR,Pago con tarjeta · STREAMLY SINTETICO · Tarjeta •• 1111`),
    ...months.slice(0, 4).map((month, index) => `gym${index},${month}-01,-35.00,EUR,Recibo · GIMNASIO SINTESIS CLUB`),
    // Charged twice on one day.
    "st9,2026-10-05,-9.99,EUR,Pago con tarjeta · STREAMLY SINTETICO · Tarjeta •• 1111",
    // Possibly cancelled, still within three periods: «под вопросом».
    ...months.slice(0, 5).map((month, index) => `ra${index},${month}-20,-9.50,EUR,Pago con tarjeta · SYNTHETIC RADIO · Tarjeta •• 1111`),
    "y1,2024-12-20,-99.00,EUR,Pago con tarjeta · SYNTHETIC IDE YEARLY · Tarjeta •• 1111",
    "y2,2025-12-19,-99.00,EUR,Pago con tarjeta · SYNTHETIC IDE YEARLY · Tarjeta •• 1111",
    "h1,2026-11-21,-7.00,EUR,Pago con tarjeta · SYNTHETIC HOSTING · Tarjeta •• 1111",
    // A busy payee: 4,99 every month among purchases under the same text — «Похоже на подписку».
    ...months.flatMap((month, index) => [`am${index},${month}-03,-4.99,EUR,AMZN Mktp ES`,
      ...[8, 12, 17, 21, 26].map((day, at) => `ab${index}x${at},${month}-${String(day).padStart(2, "0")},-${[1.2, 7.9, 2.3, 4.99, 6.6, 3.1, 8.4, 1.9, 2.8, 7.2, 1.5, 9.1][(index * 5 + at) % 12].toFixed(2)},EUR,AMZN Mktp ES`)]),
  ]);
  await load(rub.id, months.slice(1).map((month, index) => `r${index},${month}-15,-299.00,RUB,Синтетический Кинотеатр`));
  // The yearly IDE is a business tool: its charges are already labelled Autónomo.
  await call("personal.label", { operations: ["y1", "y2"].map(id => ({ account: personal.id, id })), sphere: "business" });
  // A registry client who reimburses the hosting added by hand below.
  await call("registry.add", { kind: "business", id: "biz-synth", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "client-synth", businessId: "biz-synth", name: "Клиент Синтез" });
  // One AI charge the owner labelled by hand: «Применить к её операциям» leaves it unless asked.
  await call("personal.label", { operations: [{ account: personal.id, id: "ai0" }], category: "telecom" });
  return { personal: personal.id, rub: rub.id };
}

test("подписки: найденные, прогноз, карточка, сфера и её операции, скрытие, отмена, ручная", { timeout: 240_000 }, async t => {
  // The states («возможно» / «вероятно отменена») follow today: the day the expected values were written, not the real clock.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Подписки");
  await sectionShown(page, "Подписки");
  // A section free of the client and month: no context bar above it.
  assert.equal(await body.getByRole("region", { name: "Контекст расчётов" }).count(), 0);
  const spain = body.getByRole("table", { name: "Подписки · Испания" });
  const russia = body.getByRole("table", { name: "Подписки · Россия" });
  await spain.waitFor();
  const rowsOf = locator => locator.locator(":scope > tbody > tr:not(.ledger-table-detail)").evaluateAll(rows => rows
    .map(row => [...row.cells].map(cell => cell.innerText.trim())));
  assert.deepEqual((await rowsOf(spain)).map(row => row.slice(0, 8)), [
    ["GIMNASIO SINTESIS CLUB", "Личное", "Без категории", "Месяц", `35,00${nb}€\n01.09.2026`, `35,00${nb}€`, "01.10.2026", "Возможно отменена"],
    ["STREAMLY SINTETICO", "Личное", "Без категории", "Месяц", `9,99${nb}€\n05.11.2026`, `9,99${nb}€\nдвойное списание`, "05.12.2026", "Активна"],
    ["SYNTHETIC AI LABS", "Личное", "Без категории", "Месяц", `22,00${nb}€\n14.11.2026`, `22,00${nb}€\n↑ рост цены`, "14.12.2026", "Активна"],
    ["SYNTHETIC AI LABS", "Личное", "Без категории", "Месяц", `200,00${nb}€\n08.11.2026`, `200,00${nb}€`, "08.12.2026", "Активна"],
    ["SYNTHETIC IDE YEARLY", "Autónomo", "Без категории", "Год", `99,00${nb}€\n19.12.2025`, `99,00${nb}€`, "19.12.2026", "Активна"],
    ["SYNTHETIC RADIO", "Личное", "Без категории", "Месяц", `9,50${nb}€\n20.10.2026`, `9,50${nb}€`, "20.11.2026", "Возможно отменена"],
  ]);
  assert.deepEqual((await rowsOf(russia)).map(row => row.slice(0, 8)), [
    ["Синтетический Кинотеатр", "Личное", "Без категории", "Месяц", `299,00${nb}₽\n15.11.2026`, `299,00${nb}₽`, "15.12.2026", "Активна"],
  ]);
  const upcoming = body.getByRole("region", { name: "В ближайшие 30 дней" });
  const metrics = async () => (await upcoming.locator(".ledger-metric").evaluateAll(items => items.map(item => item.innerText.trim()
    .replace(/\s+/gu, " "))));
  assert.deepEqual(await metrics(), [
    `Испания · Личное 231,99 € списаний: 3`, `Испания · Autónomo 99,00 € списаний: 1`, `Россия · Личное 299,00 ₽ списаний: 1`,
  ]);
  // Possibly cancelled: the radio (next 20.12) is apart from the totals; the gym is three months past its last charge.
  assert.equal((await upcoming.getByRole("note", { name: "Под вопросом" }).innerText()).replace(/\s+/gu, " "),
    "Под вопросом (возможно отменены, в итог не входят): Испания · Личное 9,50 € (1).");

  async function shoot(name) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(sizes => {
        const node = document.querySelector(".ledger-subscriptions");
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, allowedFontSizes);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `subscriptions-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });
  await shoot("list");

  // The card of the raised tariff: charges and prices; the sphere changes, the operations wait for the owner's word.
  await spain.getByRole("button", { name: "Открыть подписку SYNTHETIC AI LABS" }).first().click();
  const card = spain.getByRole("group", { name: "Подписка SYNTHETIC AI LABS" });
  await card.getByText(`Цена выросла 20,00${nb}€ → 22,00${nb}€ с 12.09.2026.`, { exact: true }).waitFor();
  assert.equal((await rowsOf(card.getByRole("table", { name: "Списания · SYNTHETIC AI LABS" }))).length, 6);
  assert.deepEqual(await rowsOf(card.getByRole("table", { name: "Цены · SYNTHETIC AI LABS" })),
    [["12.09.2026", `20,00${nb}€`, `22,00${nb}€`]]);
  const edit = card.getByRole("region", { name: "Правка подписки" });
  await edit.getByRole("combobox", { name: "Сфера" }).selectOption("business");
  await edit.getByRole("combobox", { name: "Категория" }).selectOption("subscriptions");
  await edit.getByRole("button", { name: "Сохранить" }).click();
  await card.getByText("Сохранено. Операции не переразмечены: для этого — «Применить к её операциям».", { exact: true }).waitFor();
  await shoot("card");
  await card.getByRole("button", { name: "Применить к её операциям" }).click();
  const dialog = page.getByRole("dialog", { name: "Применить к её операциям" });
  await dialog.getByText(/^Операций, у которых изменится разметка: 5\./u).waitFor();
  await shoot("apply");
  await dialog.getByRole("checkbox", { name: /^Перезаписать и вашу ручную разметку \(1/u }).check();
  await dialog.getByText(/^Операций, у которых изменится разметка: 6\./u).waitFor();
  await dialog.getByRole("button", { name: "Разметить: 6" }).click();
  await card.getByText("Размечено операций: 6.", { exact: true }).waitFor();
  assert.deepEqual((await metrics())[1], `Испания · Autónomo 121,00 € списаний: 2`);

  // Merge the radio into the stream, then «Разъединить».
  await spain.getByRole("button", { name: "Открыть подписку STREAMLY SINTETICO" }).click();
  let stream = spain.getByRole("group", { name: "Подписка STREAMLY SINTETICO" });
  await stream.getByRole("combobox", { name: "Объединить с" }).selectOption({ label: `SYNTHETIC RADIO · 9,50${nb}€` });
  await stream.getByRole("button", { name: "Объединить", exact: true }).click();
  await spain.getByRole("button", { name: "Открыть подписку SYNTHETIC RADIO" }).waitFor({ state: "detached" });
  await spain.getByRole("button", { name: "Открыть подписку STREAMLY SINTETICO" }).click();
  stream = spain.getByRole("group", { name: "Подписка STREAMLY SINTETICO" });
  await stream.getByRole("list", { name: "Объединённые подписки" }).getByText("SYNTHETIC RADIO · списаний: 5", { exact: true }).waitFor();
  await shoot("merged");
  await stream.getByRole("button", { name: "Разъединить «SYNTHETIC RADIO»" }).click();
  await spain.getByRole("button", { name: "Открыть подписку SYNTHETIC RADIO" }).waitFor();

  // «Это не подписка» for the gym, «Отменена» for the cinema.
  await spain.getByRole("button", { name: "Открыть подписку GIMNASIO SINTESIS CLUB" }).click();
  await spain.getByRole("group", { name: "Подписка GIMNASIO SINTESIS CLUB" }).getByRole("button", { name: "Это не подписка" }).click();
  await spain.getByRole("button", { name: "Открыть подписку GIMNASIO SINTESIS CLUB" }).waitFor({ state: "detached" });
  await russia.getByRole("button", { name: "Открыть подписку Синтетический Кинотеатр" }).click();
  const cinema = russia.getByRole("group", { name: "Подписка Синтетический Кинотеатр" });
  // A cancellation ahead, then another date: «Отменить» returns the date it had, not «бессрочно»
  // (docs/specs/2026-12-13-ui-undo-design.md, review of U6).
  const undo = page.locator(".ledger-undo");
  const open = () => russia.getByRole("button", { name: "Открыть подписку Синтетический Кинотеатр" }).click();
  await cinema.getByRole("textbox", { name: "Отменена с" }).fill("20.12.2026");
  await cinema.getByRole("button", { name: "Отметить «Отменена»" }).click();
  await undo.getByText("«Синтетический Кинотеатр» отменена с 20.12.2026.", { exact: true }).waitFor();
  await open();
  await cinema.getByText(/отменена с 20\.12\.2026/u).waitFor();
  await cinema.getByRole("textbox", { name: "Отменена с" }).fill("25.12.2026");
  await cinema.getByRole("button", { name: "Отметить «Отменена»" }).click();
  await undo.getByText("«Синтетический Кинотеатр» отменена с 25.12.2026.", { exact: true }).waitFor();
  await undo.getByRole("button", { name: "Отменить", exact: true }).click();
  await undo.getByText("Отменено.", { exact: true }).waitFor();
  await open();
  await cinema.getByText(/отменена с 20\.12\.2026/u).waitFor();
  await cinema.getByRole("textbox", { name: "Отменена с" }).fill("01.12.2026");
  await cinema.getByRole("button", { name: "Отметить «Отменена»" }).click();
  await russia.getByText("Отменена", { exact: true }).waitFor();
  assert.deepEqual((await metrics()).some(item => item.startsWith("Россия")), false);
  await body.getByRole("search", { name: "Фильтры подписок" }).getByRole("combobox", { name: "Показать" }).selectOption("hidden");
  await spain.getByRole("button", { name: "Открыть подписку GIMNASIO SINTESIS CLUB" }).waitFor();
  await body.getByRole("search", { name: "Фильтры подписок" }).getByRole("combobox", { name: "Показать" }).selectOption("");

  // A manual subscription from a single operation: found, taken, saved; it is in the forecast at once.
  await body.getByRole("button", { name: "Найти и добавить вручную" }).click();
  const manual = body.getByRole("region", { name: "Найти и добавить вручную" });
  await manual.getByRole("searchbox", { name: "Описание операции содержит" }).fill("hosting");
  await manual.getByRole("button", { name: "Найти" }).click();
  await manual.getByRole("button", { name: /^Взять операцию 21\.11\.2026/u }).click();
  const form = manual.getByRole("form", { name: "Новая подписка" });
  assert.equal(await form.getByRole("textbox", { name: "Название" }).inputValue(), "SYNTHETIC HOSTING");
  assert.equal(await form.getByRole("textbox", { name: "Следующее списание" }).inputValue(), "21.12.2026");
  await form.getByRole("combobox", { name: "Сфера" }).selectOption("business");
  // Template bounds: an amount range and the day; a client who reimburses it.
  await form.getByRole("textbox", { name: "Сумма от" }).fill("5,00");
  await form.getByRole("textbox", { name: "Сумма до" }).fill("4,00");
  await form.getByText("Верхняя граница меньше нижней.", { exact: true }).waitFor();
  assert.equal(await form.getByRole("button", { name: "Добавить подписку" }).isDisabled(), true);
  await form.getByRole("textbox", { name: "Сумма до" }).fill("10,00");
  await form.getByRole("textbox", { name: "День списания" }).fill("21");
  await form.getByRole("combobox", { name: "Возмещает" }).selectOption("client-synth");
  await shoot("manual");
  await form.getByRole("button", { name: "Добавить подписку" }).click();
  await manual.waitFor({ state: "detached" });
  await spain.getByText("заведена вручную", { exact: true }).waitFor();
  await spain.getByText("возмещает Клиент Синтез", { exact: true }).waitFor();
  assert.deepEqual((await metrics())[1], `Испания · Autónomo 128,00 € списаний: 3 · к возмещению 7,00 €`);
  // The card keeps the bounds it was made with.
  await spain.getByRole("button", { name: "Открыть подписку SYNTHETIC HOSTING" }).click();
  const hosting = spain.getByRole("group", { name: "Подписка SYNTHETIC HOSTING" });
  assert.deepEqual(await Promise.all(["Сумма от, EUR", "Сумма до, EUR", "День списания"].map(name =>
    hosting.getByRole("textbox", { name }).inputValue())), ["5,00", "10,00", "21"]);
  assert.equal(await hosting.getByRole("combobox", { name: "Возмещает" }).inputValue(), "client-synth");
  await spain.getByRole("button", { name: "Открыть подписку SYNTHETIC HOSTING" }).click();
  await shoot("after");

  // «Проверьте»: the busy payee's 4,99 waits for the owner's word, then becomes a subscription.
  const review = body.getByRole("table", { name: "Похоже на подписку" });
  assert.deepEqual((await rowsOf(review)).map(row => row.slice(0, 6)), [["AMZN Mktp ES", "Испания", "Месяц", `4,99${nb}€`, "03.11.2026", "6"]]);
  await review.getByRole("button", { name: "Да, подписка: AMZN Mktp ES" }).click();
  await review.waitFor({ state: "detached" });
  await spain.getByRole("button", { name: "Открыть подписку AMZN Mktp ES" }).waitFor();
  // The word is taken at once and offered back (docs/specs/2026-12-13-ui-undo-design.md): «Отменить» returns the payee
  // to «Проверьте», and the word is given again.
  await undo.getByText("«AMZN Mktp ES» — подписка.", { exact: true }).waitFor();
  await undo.getByRole("button", { name: "Отменить", exact: true }).click();
  await undo.getByText("Отменено.", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Да, подписка: AMZN Mktp ES" }).waitFor();
  await review.getByRole("button", { name: "Да, подписка: AMZN Mktp ES" }).click();
  await review.waitFor({ state: "detached" });
  await spain.getByRole("button", { name: "Открыть подписку AMZN Mktp ES" }).waitFor();

  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W4 and W7). At 2560 px the screen is the
  // pane less its gutters (2283 px); the opened subscription's card stands in a 460 px column 14 px from the tables and
  // the table does not unfold. The tables have 1809 px: the countries stand one under another. From 2200 px of the
  // tables' own width — a window of 2951 px — the two stand side by side, 28 px apart.
  const countries = () => page.evaluate(() => {
    const [es, ru] = [...document.querySelectorAll(".ledger-subscriptions .ledger-subscriptions-regions > .ledger-subscriptions-region")].map(node => node.getBoundingClientRect());
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return { screen: Math.round(box(".ledger-subscriptions").width), tables: Math.round(box(".ledger-detail-centre").width), beside: ru.top === es.top, gap: Math.round(ru.left - es.right),
      scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(200);
  const column = body.getByRole("complementary", { name: "Выбранная подписка" });
  await column.getByText("Нажмите «Открыть» в строке подписки: здесь встанут её списания, сфера и действия.", { exact: true }).waitFor();
  assert.deepEqual(await countries(), { screen: 2283, tables: 1809, beside: false, gap: -1809, scroll: true });
  await spain.getByRole("button", { name: "Открыть подписку STREAMLY SINTETICO" }).click();
  await column.getByRole("region", { name: "STREAMLY SINTETICO" }).waitFor();
  assert.deepEqual(await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const [centre, side] = [".ledger-detail-centre", ".ledger-detail-column"].map(box);
    return { side: Math.round(side.width), gap: Math.round(side.left - centre.right), level: Math.round(side.top - centre.top),
      unfolded: document.querySelectorAll(".ledger-subscriptions tr.ledger-table-detail").length };
  }), { side: 460, gap: 14, level: 0, unfolded: 0 });
  if (shots) await page.screenshot({ path: resolve(shots, "subscriptions-2560-light.png") });
  // Review of W7: a dialog opened from the card closes on Escape — the card's own Escape (the focus back to the row's
  // button) does not take the key from it.
  const wideCard = column.getByRole("region", { name: "STREAMLY SINTETICO" });
  await wideCard.getByRole("region", { name: "Правка подписки" }).getByRole("combobox", { name: "Категория" }).selectOption("subscriptions");
  await wideCard.getByRole("region", { name: "Правка подписки" }).getByRole("button", { name: "Сохранить" }).click();
  await wideCard.getByText("Сохранено. Операции не переразмечены: для этого — «Применить к её операциям».", { exact: true }).waitFor();
  await wideCard.getByRole("button", { name: "Применить к её операциям" }).click();
  const asked = page.getByRole("dialog", { name: "Применить к её операциям" });
  await asked.waitFor();
  await page.keyboard.press("Escape");
  await asked.waitFor({ state: "detached" });
  await wideCard.waitFor();
  await spain.getByRole("button", { name: "Открыть подписку STREAMLY SINTETICO" }).click();
  await column.getByText(/^Нажмите «Открыть»/u).waitFor();
  // Review of W4: a form's field does not stretch with the pane — 360 px at most on a wide one.
  const fields = () => page.evaluate(() => [...document.querySelectorAll(".ledger-subscriptions-filters .ledger-field")].map(node => Math.round(node.getBoundingClientRect().width)));
  assert.deepEqual(await fields(), [360, 360, 360]);
  await page.setViewportSize({ width: 2951, height: 1200 });
  await page.waitForTimeout(200);
  assert.deepEqual(await countries(), { screen: 2674, tables: 2200, beside: true, gap: 28, scroll: true });
  await page.setViewportSize({ width: 2950, height: 1200 });
  await page.waitForTimeout(200);
  assert.deepEqual([(await countries()).tables, (await countries()).beside], [2199, false]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(200);

  // «Личные финансы» show each operation's subscription.
  await openSection(page, "Личные финансы");
  const operations = body.getByRole("table", { name: "Операции всех счетов" });
  await operations.getByText("Подписка: STREAMLY SINTETICO", { exact: true }).first().waitFor();

  // The wide dashboard, W8: the tabs of «Финансы» carry each other in a short form. Beside «Личные финансы» — what the
  // subscriptions take in the next thirty days, as «Подписки» say it above: 214,98 € personal, 128,00 € autónomo, the
  // radio in doubt apart.
  await page.setViewportSize({ width: 2560, height: 1200 });
  const nearCard = async title => {
    const region = body.getByRole("complementary", { name: "Соседние разделы" }).getByRole("region", { name: `Рядом: ${title}`, exact: true });
    await region.locator(".ledger-near-value").first().waitFor();
    return { note: await region.locator(".ledger-near-note").first().textContent(), values: await region.locator(".ledger-near-value").allTextContents(),
      rows: await region.locator(".ledger-near-rows > div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])) };
  };
  assert.deepEqual(await nearCard("Подписки"), { note: "До 02.01.2027 · Испания · Личное · списаний: 3", values: [`214,98${nb}€`],
    rows: [["Испания · Autónomo · списаний: 3", `128,00${nb}€`], ["Под вопросом · Испания · Личное", `9,50${nb}€`]] });
  // Beside «Подписки» — the month of the context bar in «Личные финансы»'s own sums. November by the seed: 22,00 + 200,00
  // + 9,99 + 7,00 + 4,99 and five purchases of 24,89 € — 268,87 € spent, nothing earned; Russia's 299,00 ₽ apart.
  await page.getByRole("button", { name: "Предыдущий месяц", exact: true }).click();
  await openSection(page, "Подписки");
  assert.deepEqual(await nearCard("Личные финансы"), { note: "Разница · ноябрь 2026 · Испания", values: [`−268,87${nb}€`, `−299,00${nb}₽`],
    rows: [["Доходы", `0,00${nb}€`], ["Расходы", `268,87${nb}€`]] });
  // The neighbour stands in the column of the opened subscription, under its hint.
  assert.deepEqual(await page.evaluate(() => {
    const [hint, near] = [".ledger-detail-column", ".ledger-detail-near"].map(selector => document.querySelector(selector).getBoundingClientRect());
    return { under: near.top >= hint.bottom, same: Math.round(near.left - hint.left), width: Math.round(near.width) };
  }), { under: true, same: 0, width: 460 });
  assert.deepEqual(errors, []);
});
