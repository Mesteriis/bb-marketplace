// «Время и встречи»: month line in hours and minutes, one records table, the meeting queue with per-state actions.
// Run with ESBUILD, PLAYWRIGHT_CORE, LEDGER_TEST_MODULES and CHROME as the other UI stands; LEDGER_TIME_SHOTS saves screenshots.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = process.env.LEDGER_TEST_MODULES.split(":");
const shots = process.env.LEDGER_TIME_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))], bundle: true, jsx: "automatic", write: false, outdir: "out",
  nodePaths: modules, alias: { react: resolve(modules[0], "react"), "react-dom": resolve(modules[0], "react-dom") },
});
const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
const browser = await chromium.launch({ executablePath: process.env.CHROME });

// BB's palette, as the native-workspace stand sets it: without it accents fall back to the system Highlight.
const palette = `:root { --background: #f7f7f9; --foreground: rgb(25, 30, 35); --card: white; --border: #d7dadf;
  --primary: #424eb3; --primary-foreground: white; --muted-foreground: #5c6170; }
@media (prefers-color-scheme: dark) { :root { --background: #171922; --foreground: rgb(225, 230, 235); --card: #21242e;
  --border: #414554; --primary: #abb6ff; --primary-foreground: #11121a; --muted-foreground: #a3a8b8; } }
body { background: var(--background); color: var(--foreground); }`;

async function open(width, colorScheme, screen = "time") {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme, timezoneId: "Europe/Madrid" });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://ledger.test/**", route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>${palette}${css}</style><div id="root"></div><script>${js}</script></html>` }));
  await page.goto(`https://ledger.test/?screen=${screen}`);
  await page.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
  return { page, errors };
}

const calls = (page, name) => page.evaluate(method => window.ledgerTimeCalls.filter(call => call[0] === method).map(call => call[1]), name);
const fits = async (page, where) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, where);

try {
  const { page, errors } = await open(1440, "light");
  const tab = name => page.getByRole("tab", { name: new RegExp(`^${name}`) });
  const queue = page.getByRole("table", { name: "Встречи за месяц" });
  const row = title => queue.locator("tr").filter({ has: page.getByRole("cell", { name: title, exact: true }) });
  const actions = title => row(title).getByRole("button").allTextContents();
  const button = name => page.getByRole("button", { name, exact: true });

  // Month line in hours and minutes; records: one table with review rows first and the meeting source named.
  assert.equal((await page.getByLabel("Сводка месяца").innerText()).replace(/\s+/g, " "),
    "2 ч 12 мин · Синтетический проект 2 ч 2 мин · на проверку: 1");
  const records = page.getByRole("table", { name: "Записи времени за месяц" });
  assert.deepEqual(await records.locator(".ledger-table-group").allTextContents(), ["На проверке", "03.11.2026", "02.11.2026"]);
  assert.deepEqual(await records.locator("td[data-label='Длительность']").allTextContents(), ["10 мин", "32 мин", "1 ч 30 мин"]);
  assert.deepEqual(await records.locator("td[data-label='Источник']").allTextContents(), ["Jira", "Jira", "Встреча"]);
  assert.equal(await page.getByRole("form", { name: "Добавить время" }).count(), 0);
  await button("Добавить время").click();
  await page.getByRole("form", { name: "Добавить время" }).waitFor();
  assert.equal(await page.getByLabel("Дата", { exact: true }).getAttribute("placeholder"), "дд.мм.гггг");
  if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, "time-records-1440-light.png") });
  await page.getByRole("button", { name: "Закрыть", exact: true }).click();

  // The stand carries BB's palette: the counter wears the theme's accent, not the system Highlight.
  assert.equal(await tab("Встречи").locator(".ledger-tab-count").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(66, 78, 179)");
  // Meetings tab: the counter counts by the close rule for the client's projects — ready, needing review and
  // with several tasks; a meeting without a task and another client's meeting do not count.
  assert.equal(await tab("Встречи").locator(".ledger-tab-count").textContent(), "3");
  await tab("Встречи").click();
  await page.getByText("Календарь встреч не обновился: синтетическая причина", { exact: true }).waitFor();
  assert.equal(await page.getByRole("status", { name: "Очередь встреч может быть неполной" }).count(), 1);
  assert.equal(await row("Учтённая встреча").count(), 0);
  assert.equal(await row("Чужая встреча OTH-1").count(), 0, "Встреча другого клиента не в очереди клиента");
  await page.getByText("Показать учтённые и пропущенные (2)", { exact: true }).waitFor();

  // The browser runs in Madrid; the start reads in the accounting zone the queue names (Moscow).
  assert.equal(await row("Синк ABC-1").locator("td[data-label='Дата и время']").textContent(), "03.11.2026 12:00");
  assert.deepEqual(await actions("Синк ABC-1"), ["Списать", "Выбрать задачу", "Пропустить"]);
  assert.deepEqual(await actions("Обзор ABC-1"), ["Списать…", "Выбрать задачу", "Пропустить"]);
  assert.deepEqual(await actions("Планёрка"), ["Выбрать задачу", "Пропустить"]);
  assert.deepEqual(await actions("Разбор ABC-1 ABC-2"), ["Выбрать из найденных", "Выбрать задачу", "Пропустить"]);
  assert.deepEqual(await actions("Запись пропала"), ["Пропустить"]);
  await row("Запись пропала").getByText(/Запись встречи недоступна/).waitFor();
  assert.deepEqual(await actions("Снятая встреча"), ["Вернуть в очередь"]);
  assert.deepEqual(await row("Синк ABC-1").locator("td[data-label='Задача']").innerText().then(text => text.split("\n")),
    ["ABC-1", "ключ в названии"]);

  // A meeting without a recording is written only after the minutes are confirmed.
  await row("Обзор ABC-1").getByRole("button", { name: "Списать…: Обзор ABC-1" }).click();
  const confirm = page.getByRole("form", { name: "Подтверждение встречи «Обзор ABC-1»" });
  assert.equal(await confirm.getByRole("button", { name: "Списать встречу" }).isDisabled(), true);
  assert.deepEqual(await calls(page, "meeting"), []);
  if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, "time-confirm-1440-light.png") });
  await confirm.getByLabel("Подтверждаю длительность 30 мин").check();
  // Changing the minutes withdraws the confirmation: the owner confirms the new figure.
  await row("Обзор ABC-1").getByLabel("Минуты встречи «Обзор ABC-1»").fill("31");
  assert.equal(await confirm.getByLabel("Подтверждаю длительность 31 мин").isChecked(), false);
  assert.equal(await confirm.getByRole("button", { name: "Списать встречу" }).isDisabled(), true);
  await row("Обзор ABC-1").getByLabel("Минуты встречи «Обзор ABC-1»").fill("30");
  await confirm.getByLabel("Подтверждаю длительность 30 мин").check();
  await confirm.getByRole("button", { name: "Списать встречу" }).click();
  await page.getByText("Встреча списана.", { exact: true }).waitFor();
  const [scheduled] = await calls(page, "meeting");
  assert.deepEqual({ ...scheduled, id: undefined }, {
    id: undefined, taskId: "ABC-1", projectId: "project", contractId: "contract", eventKey: "ev-review", minutes: 30, confirmed: true,
  });
  assert.deepEqual(await calls(page, "submit"), [{ id: scheduled.id }]);
  assert.equal(await row("Обзор ABC-1").count(), 0, "The written meeting leaves the queue without a reload");

  // A ready meeting is written with the minutes in its row.
  await row("Синк ABC-1").getByLabel("Минуты встречи «Синк ABC-1»").fill("35");
  await row("Синк ABC-1").getByRole("button", { name: "Списать: Синк ABC-1" }).click();
  await page.getByText("Встреча списана.", { exact: true }).waitFor();
  await row("Синк ABC-1").waitFor({ state: "detached" });
  const [, recorded] = await calls(page, "meeting");
  assert.deepEqual({ ...recorded, id: undefined }, {
    id: undefined, taskId: "ABC-1", projectId: "project", contractId: "contract", meetingId: "rec-1", minutes: 35,
  });
  // Left: the meeting with several tasks.
  assert.equal(await tab("Встречи").locator(".ledger-tab-count").textContent(), "1");

  // Series binding exists only for a meeting in a series; meeting tasks are managed from the picker.
  await row("Разбор ABC-1 ABC-2").getByRole("button", { name: "Выбрать задачу: Разбор ABC-1 ABC-2" }).click();
  const lonely = page.getByRole("form", { name: "Задача для встречи «Разбор ABC-1 ABC-2»" });
  assert.equal(await lonely.getByRole("radio", { name: "Вся серия" }).isDisabled(), true);
  await lonely.getByText("У этой встречи нет серии.", { exact: true }).waitFor();
  await row("Планёрка").getByRole("button", { name: "Выбрать задачу: Планёрка" }).click();
  const choose = page.getByRole("form", { name: "Задача для встречи «Планёрка»" });
  assert.equal(await choose.getByRole("radio", { name: "Вся серия" }).isDisabled(), false);
  const taskSelect = choose.getByRole("combobox", { name: "Задача для встреч" });
  assert.deepEqual(await taskSelect.getByRole("option").allTextContents(), ["Выберите задачу", "ABC-7 · Встречи с клиентом"]);
  await page.getByText("Изменить задачи для встреч проекта «Синтетический проект»", { exact: true }).click();
  const manage = page.getByRole("form", { name: "Добавить задачу для встреч" });
  await manage.getByLabel("Ключ задачи").fill("abc-8");
  await manage.getByLabel("Название").fill("Демо");
  await manage.getByRole("button", { name: "Добавить задачу" }).click();
  await page.getByRole("button", { name: "Убрать ABC-8" }).waitFor();
  assert.deepEqual(await calls(page, "meetingTaskAdd"), [{ projectId: "project", key: "ABC-8", title: "Демо" }]);
  assert.deepEqual(await taskSelect.getByRole("option").allTextContents(),
    ["Выберите задачу", "ABC-7 · Встречи с клиентом", "ABC-8 · Демо"]);
  await page.getByRole("button", { name: "Убрать ABC-7" }).click();
  await page.getByRole("button", { name: "Убрать ABC-7" }).waitFor({ state: "detached" });
  assert.deepEqual(await calls(page, "meetingTaskRemove"), [{ projectId: "project", key: "ABC-7" }]);
  if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, "time-choose-1440-light.png") });
  await taskSelect.selectOption("ABC-8");
  await choose.getByRole("radio", { name: "Вся серия" }).check();
  await choose.getByRole("button", { name: "Сохранить привязку" }).click();
  await page.getByText("Задача встречи сохранена.", { exact: true }).waitFor();
  assert.deepEqual(await calls(page, "meetingBind"), [
    { scope: "series", subject: "series-plan", taskId: "ABC-8", projectId: "project" },
  ]);

  // Several matches: keep one of them for this meeting.
  await row("Разбор ABC-1 ABC-2").getByRole("button", { name: "Выбрать из найденных: Разбор ABC-1 ABC-2" }).click();
  const candidates = page.getByRole("form", { name: "Найденные задачи для встречи «Разбор ABC-1 ABC-2»" });
  await candidates.getByRole("radio", { name: "ABC-2 · Синтетический проект" }).check();
  await candidates.getByRole("button", { name: "Выбрать задачу" }).click();
  await page.getByText("Задача встречи сохранена.", { exact: true }).waitFor();
  assert.deepEqual((await calls(page, "meetingBind")).at(-1),
    { scope: "meeting", subject: "ev-many", taskId: "ABC-2", projectId: "project", contractId: "contract-2" });

  // Skip and return; a cancelled meeting goes back to the queue.
  await row("Планёрка").getByRole("button", { name: "Пропустить: Планёрка" }).click();
  await row("Планёрка").waitFor({ state: "detached" });
  assert.deepEqual(await calls(page, "meetingSkip"), [{ subject: "ev-free", skipped: true }]);
  await page.getByLabel(/Показать учтённые и пропущенные/).check();
  assert.equal(await row("Учтённая встреча").getAttribute("data-muted"), "true");
  await row("Планёрка").getByRole("button", { name: "Вернуть: Планёрка" }).click();
  await page.getByText("Встреча возвращена в очередь.", { exact: true }).waitFor();
  assert.deepEqual((await calls(page, "meetingSkip")).at(-1), { subject: "ev-free", skipped: false });
  await row("Снятая встреча").getByRole("button", { name: "Вернуть в очередь: Снятая встреча" }).click();
  await page.getByText("Встреча возвращена в очередь.", { exact: true }).waitFor();
  assert.deepEqual(await calls(page, "meetingReinstate"), [{ subject: "ev-gone" }]);

  // Every meeting without a task at once, after a confirmation; «Вернуть» brings one back.
  await button("Пропустить все без задачи (1)").click();
  const bulk = page.getByRole("group", { name: "Пропустить встречи без задачи" });
  await bulk.getByText("Пропустить встречи без задачи за месяц: 1? Каждую можно вернуть кнопкой «Вернуть».", { exact: true }).waitFor();
  await bulk.getByRole("button", { name: "Отмена", exact: true }).click();
  assert.equal(await bulk.count(), 0);
  assert.equal((await calls(page, "meetingSkip")).length, 2);
  // A failure part way names how many were skipped.
  await page.evaluate(() => { window.ledgerFailSkip = true; });
  await button("Пропустить все без задачи (1)").click();
  await bulk.getByRole("button", { name: "Пропустить все", exact: true }).click();
  await page.getByText("Пропущено 0 из 1. Синтетический сбой пропуска", { exact: true }).waitFor();
  await page.evaluate(() => { window.ledgerFailSkip = false; });
  if (await bulk.count() === 0) await button("Пропустить все без задачи (1)").click();
  await bulk.getByRole("button", { name: "Пропустить все", exact: true }).click();
  await page.getByText("Пропущено встреч без задачи: 1.", { exact: true }).waitFor();
  assert.deepEqual((await calls(page, "meetingSkip")).at(-1), { subject: "ev-free", skipped: true });
  assert.equal(await button("Пропустить все без задачи (1)").count(), 0);
  await row("Планёрка").getByRole("button", { name: "Вернуть: Планёрка" }).waitFor();
  // «Все клиенты»: every meeting is listed and counted.
  // Left by now: the meeting with several tasks, the reinstated one (needs review) and the other client's ready meeting.
  await page.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("");
  await tab("Встречи").click();
  await row("Чужая встреча OTH-1").waitFor();
  assert.equal(await tab("Встречи").locator(".ledger-tab-count").textContent(), "3");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS 1440: ч/мин, одна таблица записей, действия по состоянию, подтверждение длительности, серия, найденные задачи, пропуск");

  // Layout in both themes and widths with the forms and pickers open.
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"]) {
      const { page, errors } = await open(width, scheme);
      await fits(page, `${width} ${scheme} записи`);
      await page.getByRole("button", { name: "Добавить время", exact: true }).click();
      await fits(page, `${width} ${scheme} форма`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `time-records-${width}-${scheme}.png`) });
      await page.getByRole("tab", { name: /^Встречи/ }).click();
      await page.getByLabel(/Показать учтённые и пропущенные/).check();
      await page.getByRole("button", { name: "Выбрать задачу: Планёрка" }).click();
      await page.getByText("Изменить задачи для встреч проекта «Синтетический проект»", { exact: true }).click();
      await page.waitForTimeout(200);
      await fits(page, `${width} ${scheme} выбор задачи`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `time-meetings-choose-${width}-${scheme}.png`) });
      await page.getByRole("button", { name: "Списать…: Обзор ABC-1" }).click();
      await fits(page, `${width} ${scheme} подтверждение`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `time-meetings-confirm-${width}-${scheme}.png`) });
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`PASS ${width} ${scheme}: без прокрутки вбок, формы открыты`);
    }
  }

  // «Задачи для встреч» in the project card on «Клиенты».
  const clients = await open(1440, "light", "clients");
  // The projects table counts each project's meeting tasks; the row action opens them under the row.
  const projectTable = clients.page.getByRole("table", { name: "Проекты клиента" });
  assert.deepEqual(await projectTable.locator("thead th").allTextContents(),
    ["Название", "Ключ Jira", "Подключение", "Задачи для встреч", "Действия"]);
  await clients.page.waitForFunction(() => ![...document.querySelectorAll('table[aria-label="Проекты клиента"] tbody td')].some(cell => cell.textContent === "…"));
  assert.deepEqual(await projectTable.locator("tbody tr").evaluateAll(rows => rows.map(row =>
    [...row.querySelectorAll("td")].slice(0, 4).map(cell => cell.textContent))), [["Синтетический проект", "—", "Без Jira", "1"]]);
  await clients.page.getByRole("button", { name: "Задачи для встреч · Синтетический проект", exact: true }).click();
  await clients.page.getByRole("region", { name: "Задачи для встреч · Синтетический проект" }).getByText("Встречи с клиентом").waitFor();
  if (shots) await clients.page.screenshot({ fullPage: true, path: resolve(shots, "clients-meeting-tasks-1440-light.png") });
  assert.deepEqual(clients.errors, []);
  console.log("PASS: задачи для встреч в карточке проекта");
} finally {
  await browser.close();
}
