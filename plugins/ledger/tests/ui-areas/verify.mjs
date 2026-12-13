// The shell of the eight areas on the native-workspace stand (variables: tests/native-workspace/README.md): a link to a
// sub-section, the keyboard, the narrow page and «Новый счёт». LEDGER_AREAS_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_AREAS_SHOTS;

test("области: ссылка на подраздел, клавиатура, узкая страница, «Новый счёт»", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T10:00:00Z") });
  const { post, rpc } = await setup(t);
  // A saved link to a sub-section opens it with its area marked.
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-10T10:00:00Z" }, workspacePath + "/irpf");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "IRPF");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const body = page.locator("#body");
  const sub = body.getByRole("navigation", { name: "Подразделы" });
  const current = locator => locator.locator('[aria-current="page"]').allTextContents();
  const focusOnMain = () => page.evaluate(() => document.activeElement?.tagName);
  assert.deepEqual(await nav.getByRole("button").allTextContents(),
    ["Обзор", "Inbox", "Cash Flow", "Работа и счета", "Финансы", "Налоги", "Документы", "Настройки"]);
  assert.deepEqual(await current(nav), ["Налоги"]);
  assert.deepEqual(await current(sub), ["IRPF"]);
  assert.deepEqual(await sub.getByRole("button").allTextContents(),
    ["Сводка", "Налоги Испании", "IRPF", "Налоговое планирование", "Книги", "Периоды", "Квартальный пакет", "Архив AEAT", "Фискальный радар"]);
  // The heading reads the area and, for a screen reader, the section after it; the eye sees the area alone.
  await body.getByRole("heading", { name: "Налоги — IRPF", level: 1, exact: true }).waitFor();
  assert.equal(await body.getByRole("main").getAttribute("aria-labelledby"), await body.getByRole("heading", { level: 1 }).getAttribute("id"));
  assert.ok((await body.locator("h1 .ledger-visually-hidden").boundingBox()).width <= 1, "название раздела в заголовке не видно глазу");
  assert.deepEqual(await body.getByRole("navigation", { name: "Путь" }).locator("span:not([aria-hidden]), strong").allTextContents(), ["Ledger", "Налоги"]);

  // A sub-section is a page of its own: the address changes and the focus goes to the content.
  await sub.getByRole("button", { name: "Периоды", exact: true }).click();
  await sectionShown(page, "Периоды");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/periods");
  assert.equal(await focusOnMain(), "MAIN");
  assert.deepEqual(await current(nav), ["Налоги"]);

  // The keyboard: an area opens on its first section by Enter; a sub-section opens by Enter too.
  await nav.getByRole("button", { name: "Работа и счета", exact: true }).focus();
  await page.keyboard.press("Enter");
  await sectionShown(page, "Счета");
  assert.equal(await focusOnMain(), "MAIN");
  assert.deepEqual(await current(sub), ["Счета"]);
  await sub.getByRole("button", { name: "Договоры", exact: true }).focus();
  await page.keyboard.press("Enter");
  await sectionShown(page, "Договоры");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/contracts");

  // An area whose only section carries its title has no sub-navigation; one under another title shows it.
  await nav.getByRole("button", { name: "Обзор", exact: true }).click();
  await sectionShown(page, "Обзор");
  assert.equal(await sub.count(), 0);
  await nav.getByRole("button", { name: "Cash Flow", exact: true }).click();
  // «Cash Flow» opens on the forecast, as the prototype's screen.
  await sectionShown(page, "Прогноз");
  assert.deepEqual(await current(sub), ["Прогноз"]);
  await body.getByRole("heading", { name: "Cash Flow — Прогноз", level: 1, exact: true }).waitFor();

  // «Новый счёт» of the top bar opens the sheet over any screen and leaves the screen where it was.
  await body.getByRole("button", { name: "Новый счёт", exact: true }).click();
  const sheet = body.getByRole("dialog", { name: "Новый счёт", exact: true });
  await sheet.waitFor();
  assert.deepEqual(await current(sub), ["Прогноз"]);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  assert.deepEqual(await current(nav), ["Cash Flow"]);
  // Inbox opens on its queue; «Разбор», «Сроки» and «Время и встречи» stand beside it.
  await nav.getByRole("button", { name: "Inbox", exact: true }).click();
  await sectionShown(page, "Очередь");
  assert.deepEqual(await sub.getByRole("button").allTextContents(), ["Очередь", "Разбор", "Сроки", "Время и встречи"]);
  // «Перенос MacTower» is offered nowhere.
  await nav.getByRole("button", { name: "Настройки", exact: true }).click();
  await sectionShown(page, "Резервные копии");
  assert.deepEqual(await sub.getByRole("button").allTextContents(), ["Резервные копии", "История"]);

  // Widths and themes: the page never scrolls sideways; on a narrow page the sub-navigation scrolls inside itself.
  // «Налоги» opens on its digest, «Сводка».
  await nav.getByRole("button", { name: "Налоги", exact: true }).click();
  await sectionShown(page, "Сводка");
  for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1280, "light"], [1163, "light"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `горизонтальная прокрутка · ${width} · ${theme}`);
    // Ledger's pane is its own scroll area: it must not scroll sideways either.
    assert.deepEqual(await body.locator(".ledger-app").evaluate(node => node.scrollWidth - node.clientWidth), 0, `панель Ledger шире себя · ${width} · ${theme}`);
    const strip = await sub.evaluate(node => [node.scrollWidth, node.clientWidth]);
    if (width === 390) assert.ok(strip[0] > strip[1], "на узкой странице подразделы прокручиваются внутри себя");
    else assert.equal(strip[0], strip[1], `подразделы помещаются · ${width}`);
    // What a screen pins is offset by exactly the pinned top bar: the variable follows the bar's real height.
    const pinned = await body.locator("main").evaluate(main => {
      const probe = document.createElement("i");
      probe.style.cssText = "position: sticky; top: var(--ledger-sticky-top, 0px)";
      main.append(probe);
      const top = parseFloat(getComputedStyle(probe).top);
      probe.remove();
      return [top, document.querySelector(".ledger-topbar").getBoundingClientRect().height];
    });
    assert.equal(pinned[0], pinned[1], `отступ липких элементов равен высоте верхней полосы · ${width}`);
    // The top bar and the page share one column.
    const edges = await page.evaluate(() => [".ledger-topbar-row", "#body main"].map(selector => Math.round(document.querySelector(selector).getBoundingClientRect().x)));
    assert.equal(edges[0], edges[1], `верхняя полоса и страница в одной колонке · ${width}`);
    // A pane narrower than the column keeps the 16 px gutters the screens were laid out with: at 1163 the stand's
    // pane is 942 px wide and the content 910, enough for what sits side by side from 900.
    if (width === 1163) assert.equal(await body.locator("main").evaluate(node => node.clientWidth - 2 * parseFloat(getComputedStyle(node).paddingLeft)), 910, "ширина содержимого · 1163");
    if (shots) await page.screenshot({ path: resolve(shots, `areas-${width}-${theme}.png`) });
  }
  assert.deepEqual(errors, []);
});

// Stage C of the overview: the envelopes and the contract's month are sections of their own, each with an address.
test("этап C: адреса «Конверты» и «Месяц договора» открывают свои разделы, «Обзор» — без строки контекста", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T10:00:00Z") });
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-10T10:00:00Z" }, workspacePath + "/month");
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Месяц договора");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const body = page.locator("#body");
  const sub = body.getByRole("navigation", { name: "Подразделы" });
  const current = locator => locator.locator('[aria-current="page"]').allTextContents();
  assert.deepEqual([await current(nav), await current(sub)], [["Работа и счета"], ["Месяц договора"]]);
  assert.deepEqual(await sub.getByRole("button").allTextContents(), ["Счета", "Месяц договора", "Клиенты", "Договоры", "Расходы и компенсации", "Закрытие месяца"]);
  await body.getByRole("heading", { name: "Работа и счета — Месяц договора", level: 1, exact: true }).waitFor();
  // The contract's month keeps its context bar and its words for a session without a chosen client.
  await page.getByRole("region", { name: "Контекст расчётов" }).waitFor();
  await body.getByText("Выберите клиента и договор в строке над разделом, чтобы увидеть обзор месяца.", { exact: true }).waitFor();

  await openSection(page, "Конверты");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/cashflow");
  assert.deepEqual([await current(nav), await current(sub)], [["Cash Flow"], ["Конверты"]]);
  assert.deepEqual(await sub.getByRole("button").allTextContents(), ["Прогноз", "Бюджет", "Конверты"]);
  assert.equal(await page.getByRole("region", { name: "Контекст расчётов" }).count(), 0);
  await body.getByRole("region", { name: "Испания · EUR" }).waitFor();

  // «Обзор»: the area alone, no sub-sections, no context bar; the focus goes to the content.
  await nav.getByRole("button", { name: "Обзор", exact: true }).click();
  await sectionShown(page, "Обзор");
  assert.equal(new URL(page.url()).pathname, workspacePath + "/overview");
  assert.equal(await sub.count(), 0);
  assert.equal(await page.getByRole("region", { name: "Контекст расчётов" }).count(), 0);
  await body.getByRole("region", { name: "Сводка денег" }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "MAIN");
  assert.deepEqual(errors, []);
});
