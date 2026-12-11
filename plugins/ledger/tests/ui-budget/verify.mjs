// «Бюджет» against the real server: Spain and Russia apart, the mandatory rent of the month, «Предложить лимиты» saved
// only by its button, an ATM withdrawal confirmed as cash, «Сверить наличные» with the spent sum split over two
// categories, «Операции» of a category in «Личные финансы» and the card on «Обзор». 1440 and 390 px, light and dark.
// Run with the native-workspace stand variables (tests/native-workspace/README.md); LEDGER_BUDGET_SHOTS saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_BUDGET_SHOTS;
const nb = " ";
const allowedFontSizes = [11, 12, 13, 15, 20, 22];

async function seed(rpc, token) {
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const bank = await call("accounts.create", {
    bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
  });
  const wallet = await call("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const content = ["id,date,amount,currency,description",
    "g9,2026-09-10,-512.00,EUR,Mercadona Síntesis", "g10,2026-10-10,-430.00,EUR,Mercadona Síntesis", "g11,2026-11-10,-498.00,EUR,Mercadona Síntesis",
    "g12,2026-12-03,-450.00,EUR,Mercadona Síntesis", "r12,2026-12-04,20.00,EUR,Mercadona Síntesis devolución",
    "c12,2026-12-05,-35.00,EUR,Café Síntesis", "atm,2026-12-10,-200.00,EUR,Retirada de efectivo · Cajero BBVA",
  ].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id: bank.id, format: "csv", content });
  await call("accounts.applyImport", { id: bank.id, format: "csv", content, confirmation: preview.token });
  await call("personal.label", { operations: ["g9", "g10", "g11", "g12", "r12"].map(id => ({ account: bank.id, id })), category: "groceries" });
  await call("personal.label", { operations: [{ account: bank.id, id: "c12" }], category: "cafe" });
  const rent = "0d6f3c2a-5b1e-4f7a-9c3d-2e1f0a9b8c7d";
  await call("personal.createCategory", { id: rent, name: "Аренда жилья", type: "expense" });
  await call("subscriptions.create", { id: "5f0c7a51-8a39-4c71-9d0b-3b7b4f3f9a10", title: "Аренда квартиры", minor: "120000", currency: "EUR",
    region: "ES", period: "month", nextDate: "2026-12-28", sphere: "personal", category: rent, minMinor: "115000", maxMinor: "140000" });
  const opening = await call("accounts.previewCashCount", { wallet: wallet.id, on: "2026-12-01", minor: "30000" });
  await call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-12-01", minor: "30000", confirmation: opening.token, lines: [] });
}

test("бюджет: регионы, обязательные, предложение лимитов, наличные, переход к операциям, карточка «Обзора»", { timeout: 240_000 }, async t => {
  // The server's day and the page's day are the same, so the pace counts to the 15th whatever day the test runs.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-15T09:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-15T09:00:00Z" }, workspacePath + "/cashflow");
  await page.addStyleTag({ content: ":root { --success: #1f8a5b; --warning: #b26b00; --destructive: #c4314b; }" +
    ":root.dark { --success: #4cc38a; --warning: #f0b357; --destructive: #ff6b81; }" });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });

  // «Обзор»: the compact card of the month.
  await sectionShown(page, "Конверты");
  const card = body.getByRole("region", { name: "Бюджет месяца" });
  await card.getByText("Бюджет месяца · Декабрь 2026", { exact: true }).waitFor();
  // The ATM withdrawal not yet confirmed as cash still counts as a debit of the card.
  assert.equal((await card.locator("dd").first().innerText()).replace(/\s+/gu, " "),
    "потрачено 665,00 €, лимитов нет · обязательных осталось 1 200,00 €");
  await card.getByRole("button", { name: "Открыть бюджет" }).click();
  await sectionShown(page, "Бюджет");
  assert.equal(await body.getByRole("region", { name: "Контекст расчётов" }).count(), 0);
  assert.equal(await body.getByRole("group", { name: "Месяц бюджета" }).locator("output").innerText(), "Декабрь 2026");

  const spain = body.getByRole("region", { name: "Испания · EUR" });
  const russia = body.getByRole("region", { name: "Россия · RUB" });
  const lines = locator => locator.evaluateAll(items => items.map(item => item.innerText.replace(/\s+/gu, " ").trim()));
  const mandatory = spain.getByRole("list", { name: "Обязательные платежи · Испания" });
  await mandatory.locator("li").first().waitFor();
  assert.deepEqual(await lines(mandatory.locator("li")),
    [`Аренда квартиры 28.12 · ожидается · диапазон 1 150,00–1 400,00 € 1 200,00 € Не обязательный`]);
  await russia.getByText("Обязательных платежей в этом месяце нет.", { exact: true }).waitFor();
  await russia.getByText("Кошелька нет: наличные RUB не учитываются.", { exact: true }).waitFor();
  await spain.getByText("Лимитов нет — предложите их по трём прошлым месяцам.", { exact: true }).waitFor();
  // Review С3: every term of the free money on its own line; the unconfirmed ATM debit is spending without a category.
  assert.deepEqual(await spain.locator('dl[aria-label="Остаётся свободным · Испания"] dt').allTextContents(), ["Поступления",
    "Обязательные без налогов", "Бюджет по лимитам", "Вне плана", "Расходы autónomo", "Отложить на налоги", "Не хватает"]);
  await spain.getByRole("button", { name: "Разметить операции без категории · Испания" }).waitFor();

  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W2b): «Прогноз» and «Конверты» stand under the
  // budget at 1440 and beside it, in a 460 px column 14 px away and on its level, from 1500 px of the pane; the regions
  // stay side by side in the centre.
  const side = body.getByRole("complementary", { name: "Соседние разделы" });
  const near = name => side.getByRole("region", { name: `Рядом: ${name}` });
  await near("Прогноз").locator(".ledger-near-value").first().waitFor();
  await near("Конверты").locator(".ledger-near-value").first().waitFor();
  const place = () => body.locator(".ledger-wide").evaluate(root => {
    const [centre, context] = [".ledger-wide-centre", ".ledger-wide-context"].map(selector => root.querySelector(selector).getBoundingClientRect());
    const [es, ru] = [...root.querySelector(".ledger-budget-regions").children].map(node => node.getBoundingClientRect());
    return { under: context.top >= centre.bottom, side: Math.round(context.width), gap: Math.round(context.left - centre.right),
      level: Math.round(context.top - centre.top), regions: ru.left >= es.right - 1 };
  });
  assert.equal((await place()).under, true, "1440: соседи под бюджетом");
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "горизонтальная прокрутка · 2560");
  assert.deepEqual(await place(), { under: false, side: 460, gap: 14, level: 0, regions: true });
  assert.deepEqual(await side.locator(".ledger-near h2").allTextContents(), ["Прогноз", "Конверты"]);
  // The narrowest wide pane, 1500 px (the stand's side panel takes 221 px more): the centre is 970 px there and the
  // regions still stand side by side (review of W2b: they fell one under another from 1500 to 1529 px).
  await page.setViewportSize({ width: 1721, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await place(), { under: false, side: 460, gap: 14, level: 0, regions: true });
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.waitForTimeout(150);
  // «Конверты»: 300,00 € in the wallet (the bank account has no balance yet) less the rent of 1 200,00 € due within the
  // month — 900,00 € short; the seed has no RETA quota, so the card says what is not subtracted. Russia has no accounts.
  const cardText = name => near(name).evaluate(node => [...node.querySelectorAll(".ledger-near-note, .ledger-near-value, .ledger-near-rows > div")]
    .map(item => item.innerText.replace(/\s+/gu, " ").trim()));
  assert.deepEqual(await cardText("Конверты"), ["Свободно · Испания · Не вычтено (нет данных): Соцстрах", "−900,00 €",
    "На счетах 300,00 €", "Резервы и обязательства нет данных", "Свободно · Россия", "нет данных"]);
  // Both neighbours show today's state whatever month the budget is turned to: each says so by its title.
  assert.deepEqual(await side.locator(".ledger-near-stamp").allTextContents(), ["сейчас", "сейчас"]);
  assert.equal(await near("Конверты").locator(".ledger-near-value").first().getAttribute("data-tone"), "error");
  // «Прогноз»: the seed has neither a goal nor a counted dip — the card says no more than it knows.
  assert.deepEqual(await cardText("Прогноз"), ["Здесь только первый провал и ближайшая цель: остальное — в прогнозе", "—"]);
  if (shots) await page.screenshot({ path: resolve(shots, "budget-wide-2560.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });

  async function shoot(name) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(sizes => {
        const node = document.querySelector(".ledger-budget");
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, allowedFontSizes);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `budget-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });
  await shoot("empty");

  // «Предложить лимиты»: 512, 430, 498 → 480; nothing saved by «Отмена».
  await spain.getByRole("button", { name: "Предложить лимиты", exact: true }).click();
  let dialog = page.locator("dialog[open]");
  const groceries = dialog.getByRole("textbox", { name: "Продукты" });
  await groceries.waitFor();
  assert.equal(await groceries.inputValue(), "480");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await spain.getByText("Лимитов нет — предложите их по трём прошлым месяцам.", { exact: true }).waitFor();
  await spain.getByRole("button", { name: "Предложить лимиты", exact: true }).click();
  dialog = page.locator("dialog[open]");
  await dialog.getByRole("textbox", { name: "Продукты" }).waitFor();
  await dialog.getByRole("button", { name: "Сохранить лимиты" }).click();
  const categories = spain.getByRole("list", { name: "Категории с лимитом · Испания" });
  await categories.waitFor();
  assert.deepEqual(await lines(categories.locator("li")), [
    `Продукты К 15-му ожидалось 232,25 € · перерасход темпа 197,75 € 430,00 € из 480,00 € Осталось 50,00 € Лимит Операции`,
  ]);

  // Review 3: «Перенести все в кошелёк» shows the spending by month before and after; a withdrawal stays spent until a count.
  await spain.getByRole("button", { name: "Перенести все в кошелёк" }).click();
  dialog = page.locator("dialog[open]");
  // Review of 917a694a: a dialog with a field opens on its first field, as on 5d1ee926 — not on «Отмена».
  assert.equal(await dialog.getByLabel("С даты", { exact: true }).evaluate(element => element === document.activeElement), true);
  await dialog.getByRole("button", { name: "Посчитать" }).click();
  const byMonth = dialog.getByRole("definition").filter({ hasText: "→" });
  await byMonth.first().waitFor();
  assert.deepEqual(await lines(dialog.locator('dl[aria-label="Траты переносимых снятий по месяцам: было → станет"] > div')),
    [`Декабрь 2026 200,00 € → 200,00 €`]);
  await shoot("batch");
  await dialog.getByRole("button", { name: "Отмена" }).click();
  await dialog.waitFor({ state: "detached" });

  // The ATM withdrawal is a transfer into the wallet, then the count splits 380 € over two categories.
  await spain.getByRole("button", { name: "Это наличные" }).click();
  await spain.getByRole("list", { name: "Снятия и внесения · Испания" }).waitFor({ state: "detached" });
  await spain.getByRole("button", { name: "Сверить наличные: Наличные EUR" }).click();
  dialog = page.locator("dialog[open]");
  await dialog.getByRole("textbox", { name: "Остаток в кошельке, €" }).fill("120");
  await dialog.getByRole("button", { name: "Посчитать траты" }).click();
  await dialog.getByText("Потрачено наличными", { exact: true }).waitFor();
  assert.equal((await dialog.getByRole("definition").last().innerText()).trim(), `380,00${nb}€`);
  await shoot("count");
  await dialog.getByRole("combobox", { name: "Категория 1" }).selectOption({ label: "Продукты" });
  await dialog.getByRole("textbox", { name: "Сумма 1" }).fill("250");
  await dialog.getByRole("button", { name: "Добавить строку" }).click();
  await dialog.getByRole("combobox", { name: "Категория 2" }).selectOption({ label: "Кафе и рестораны" });
  await dialog.getByRole("textbox", { name: "Сумма 2" }).fill("130");
  await dialog.getByRole("button", { name: "Сохранить сверку" }).click();
  await dialog.waitFor({ state: "detached" });
  await categories.getByText(`680,00${nb}€ из 480,00${nb}€`, { exact: true }).waitFor();
  assert.deepEqual(await lines(spain.getByRole("list", { name: "Кошельки · Испания" }).locator("li")),
    ["Наличные EUR остаток на 15.12.2026 120,00 € Сверить наличные"]);
  // Review of W2b: the neighbours are read again with the page. The count left 120,00 € in the wallet, so «Конверты»
  // beside says 120,00 € on the accounts and 1 080,00 € short of the rent — not the 300,00 € and 900,00 € of before.
  await near("Конверты").getByText(`−1${nb}080,00${nb}€`, { exact: true }).waitFor();
  assert.equal((await near("Конверты").locator(".ledger-near-rows > div").first().innerText()).replace(/\s+/gu, " "), "На счетах 120,00 €");
  assert.deepEqual(await lines(spain.getByRole("list", { name: "Вне плана · Испания" }).locator("li")),
    ["Кафе и рестораны 165,00 € Операции"]);
  await shoot("after");

  // «Операции» of a category open «Личные финансы» on it.
  await categories.getByRole("button", { name: "Операции: Продукты" }).click();
  await sectionShown(page, "Личные финансы");
  const operations = body.getByRole("table", { name: "Операции всех счетов" });
  await operations.getByText("Наличные · сверка 15.12.2026 · Продукты", { exact: true }).waitFor();
  assert.equal(await operations.getByText("Café Síntesis", { exact: true }).count(), 0);
  await openSection(page, "Бюджет");
  await sectionShown(page, "Бюджет");
  assert.deepEqual(errors, []);
});
