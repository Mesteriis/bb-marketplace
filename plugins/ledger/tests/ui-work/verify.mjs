import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = process.env.LEDGER_TEST_MODULES?.split(":");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  bundle: true, jsx: "automatic", write: false, outdir: "out",
  nodePaths: modules,
  alias: modules && { react: resolve(modules[0], "react"), "react-dom": resolve(modules[0], "react-dom") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
async function verifyRegistry(width, colorScheme) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("https://ledger.test/work", route => route.fulfill({
      contentType: "text/html",
      body: '<html lang="ru"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><div id="root"></div></html>',
    }));
    await page.goto("https://ledger.test/work");
    await page.evaluate(() => { window.ledgerEmptyRegistry = true; });
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

    const button = name => page.getByRole("button", { name, exact: true });
    const field = name => page.getByLabel(name, { exact: true });
    const select = name => page.getByRole("combobox", { name, exact: true });
    const inputs = name => page.evaluate(method => window.ledgerTestCalls.filter(call => call[0] === method)
      .map(([, input]) => input), name);
    async function keyboardForm(save, labels, capture) {
      const form = page.locator("form").filter({ has: button(save) });
      await form.waitFor();
      const fields = form.locator("input, select, textarea");
      assert.deepEqual(await fields.evaluateAll(nodes => nodes.map(node => node.labels[0].textContent.trim()
        .replace(Array.from(node.options ?? []).map(option => option.textContent).join(""), ""))), labels);
      await fields.first().focus();
      await page.keyboard.press("Shift+Tab");
      for (let index = 0; index < labels.length; index++) {
        await page.keyboard.press("Tab");
        assert.ok(await fields.nth(index).evaluate(node => node === document.activeElement && node.matches(":focus-visible")),
          labels[index]);
      }
      await page.keyboard.press("Tab");
      assert.ok(await button(save).evaluate(node => node === document.activeElement));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (capture && process.env.LEDGER_WORK_CAPTURE) {
        await page.screenshot({ fullPage: true, path: resolve(process.env.LEDGER_WORK_CAPTURE, `registry-${capture}-${width}-${colorScheme}.png`) });
      }
    }

    await button("Сохранить предпринимателя").waitFor();
    await keyboardForm("Сохранить предпринимателя",
      ["Название", "Налоговый номер", "Адрес", "Банк"], "business");
    await field("Название").fill("Тестовый предприниматель");
    await button("Сохранить предпринимателя").click();
    await keyboardForm("Сохранить клиента",
      ["Предприниматель", "Название", "Юридическое название", "Адрес", "Код страны", "Налоговый номер", "Тип для налогов"], "client");
    await field("Название").fill("Тестовый клиент");
    await field("Юридическое название").fill("Тестовая компания");
    await field("Код страны").fill("ES");
    await select("Тип для налогов").selectOption("es_business");
    await button("Сохранить клиента").click();

    await select("Клиент").selectOption("testovyy-klient");
    await button("Новый проект").click();
    await keyboardForm("Сохранить проект", ["Название", "Подключение Jira"], "project");
    await field("Название").fill("Local Project");
    await button("Сохранить проект").click();
    await page.getByText("Без Jira", { exact: true }).waitFor();
    // Two columns: the client list with contour, country and projects; the chosen client's card with its requisites.
    assert.deepEqual(await page.getByRole("list", { name: "Клиенты", exact: true }).locator("li").evaluateAll(rows =>
      rows.map(row => [row.querySelector(".ledger-row-title").textContent, row.querySelector(".ledger-row-detail").textContent,
        row.querySelector(".ledger-row-meta").textContent, row.getAttribute("aria-current")])),
      [["Тестовый клиент", "Контур не задан · ES", "1 проект", "true"]]);
    const card = page.getByRole("region", { name: "Клиент Тестовый клиент", exact: true });
    assert.deepEqual(await card.getByRole("definition").allTextContents(),
      ["Тестовый предприниматель", "Тестовая компания", "ES", "Испания, компания или предприниматель"]);
    assert.deepEqual(await card.getByRole("term").allTextContents(),
      ["Предприниматель", "Юридическое название", "Страна", "Тип для налогов"]);
    assert.deepEqual(await card.getByRole("table", { name: "Проекты клиента" }).locator("thead th").allTextContents(),
      ["Название", "Ключ Jira", "Подключение", "Действия"]);
    assert.deepEqual(await card.getByRole("table", { name: "Проекты клиента" }).locator("tbody tr").first().locator("td")
      .evaluateAll(cells => cells.slice(0, 3).map(cell => cell.firstChild?.textContent ?? cell.textContent)),
      ["Local Project", "—", "Без Jira"]);
    assert.equal(await page.locator(".ledger-button[data-rank='primary']").count(), 1, "Одна главная кнопка на «Клиентах»");
    assert.equal(await button("Изменить предпринимателя").count(), 0, "Предприниматель правится в настройках");
    if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ fullPage: true,
      path: resolve(process.env.LEDGER_WORK_CAPTURE, `clients-card-${width}-${colorScheme}.png`) });

    await button("Маршрут договоров").click();
    await page.getByText("Для выбранного клиента договоров пока нет.", { exact: true }).waitFor();
    await button("Новый договор").click();
    await select("Правило пересчёта").selectOption("cbr_surcharge");
    await page.getByText("Для пересчёта по курсу ЦБ выберите валюту EUR.", { exact: true }).waitFor();
    await keyboardForm("Сохранить договор",
      ["Номер договора", "Срок оплаты, дней", "Удержание IRPF клиентом", "Язык счетов и документов", "Правило пересчёта", "Надбавка, ₽ за евро", "Основание"], "contract");
    const colors = colorScheme === "dark"
      ? { border: "rgb(97, 114, 132)", focus: "rgb(137, 211, 255)" }
      : { border: "rgb(83, 106, 130)", focus: "rgb(33, 72, 152)" };
    await page.evaluate(({ border, focus }) => {
      document.documentElement.style.setProperty("--input", border);
      document.documentElement.style.setProperty("--ring", focus);
    }, colors);
    async function verifyFieldColors() {
      for (const label of ["Основание", "Надбавка, ₽ за евро"]) {
        const control = field(label);
        await control.focus();
        const actual = await control.evaluate(node => {
          const style = getComputedStyle(node);
          return { border: style.borderTopColor, focus: style.outlineColor, focusVisible: node.matches(":focus-visible") };
        });
        assert.deepEqual(actual, { ...colors, focusVisible: true }, `${label}: ${colorScheme}`);
      }
    }
    await verifyFieldColors();
    console.log(`PASS: input and textarea resolve theme border ${colors.border} and focus ${colors.focus} at ${width}px, ${colorScheme}`);

    // Supply the aliases directly so this also exercises work.css without theme.css overrides.
    const surface = page.locator("main");
    await surface.evaluate((node, { border, focus }) => {
      node.classList.remove("ledger-theme");
      node.style.setProperty("--ledger-input", border);
      node.style.setProperty("--ledger-focus", focus);
    }, colors);
    await verifyFieldColors();
    await surface.evaluate(node => {
      node.classList.add("ledger-theme");
      node.style.removeProperty("--ledger-input");
      node.style.removeProperty("--ledger-focus");
    });
    console.log(`PASS: work.css uses token colors without theme overrides at ${width}px, ${colorScheme}`);

    await field("Номер договора").fill("T-02");
    await field("Срок оплаты, дней").fill("0");
    await field("Надбавка, ₽ за евро").fill("2");
    await field("Основание").fill("Условие договора");
    await button("Сохранить договор").click();
    await page.getByRole("heading", { name: "T-02", exact: true }).waitFor();
    assert.deepEqual(await inputs("add"), [
      { kind: "business", id: "testovyy-predprinimatel", name: "Тестовый предприниматель" },
      { kind: "client", id: "testovyy-klient", businessId: "testovyy-predprinimatel",
        name: "Тестовый клиент", legalName: "Тестовая компания", country: "ES", taxKind: "es_business" },
      { kind: "project", id: "local-project", clientId: "testovyy-klient", name: "Local Project" },
      { kind: "contract", id: "t-02", clientId: "testovyy-klient", reference: "T-02", paymentTermDays: 0,
        conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Условие договора" } },
    ]);
    await button("Маршрут клиентов").click();
    await button("Изменить клиента").click();
    await field("Название").fill("Клиент после правки");
    await button("Сохранить клиента").click();
    await page.getByRole("heading", { name: "Клиент после правки", exact: true }).waitFor();
    assert.deepEqual(await inputs("update"), [{
      kind: "client", id: "testovyy-klient", businessId: "testovyy-predprinimatel",
      name: "Клиент после правки", legalName: "Тестовая компания", country: "ES", taxKind: "es_business",
    }]);
    const territory = page.getByRole("region", { name: "Территория для IVA", exact: true });
    await territory.getByText("Подсказка по индексу адреса (синтетика).", { exact: true }).waitFor();
    assert.equal(await territory.getByRole("button", { name: "Сохранить территорию", exact: true }).isDisabled(), true);
    await territory.getByRole("combobox", { name: "Клиент находится", exact: true }).selectOption("canarias");
    await territory.getByRole("button", { name: "Сохранить территорию", exact: true }).click();
    await territory.getByText(/^Без испанского IVA: получатель на Канарах, ст\. 69\.Uno\.1º LIVA\. База — в поле 120/u).waitFor();
    assert.equal(await territory.getByText("Подсказка по индексу адреса (синтетика).", { exact: true }).count(), 0);
    assert.deepEqual(await inputs("setTerritory"), [{ clientId: "testovyy-klient", territory: "canarias" }]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.LEDGER_WORK_CAPTURE) await territory.screenshot({
      path: resolve(process.env.LEDGER_WORK_CAPTURE, `clients-territory-${width}-${colorScheme}.png`) });
    await button("Контур autonomo").click();
    assert.deepEqual((await inputs("setSettlement")).at(-1), { clientId: "testovyy-klient", contractId: "t-02",
      contour: "autonomo", currency: "EUR", accountId: "synthetic-account" });
    await page.getByRole("list", { name: "Клиенты", exact: true }).getByText("Autónomo · ES", { exact: true }).waitFor();

    await button("Новый проект").click();
    await field("Название").fill("Second Project");
    await button("Сохранить проект").click();
    await select("Проект").selectOption("local-project");
    await button("Изменить проект Local Project").click();
    await field("Название").fill("Несохранённое название");
    await select("Проект").selectOption("second-project");
    assert.equal(await button("Сохранить проект").count(), 0, "Смена проекта закрывает правку прежней записи");
    await select("Проект").selectOption("local-project");
    assert.equal(await button("Сохранить проект").count(), 0, "Возврат к проекту не открывает старую форму");
    assert.equal((await inputs("update")).length, 1);

    await button("Изменить проект Local Project").click();
    await field("Название").fill("Local Project Updated");
    await button("Сохранить проект").click();
    await page.getByRole("table", { name: "Проекты клиента" }).getByText("Local Project Updated", { exact: true }).waitFor();
    assert.deepEqual((await inputs("update")).at(-1), {
      kind: "project", id: "local-project", clientId: "testovyy-klient", name: "Local Project Updated",
    });

    await button("Новый клиент").click();
    await field("Название").fill("Second Client");
    await button("Сохранить клиента").click();
    await button("Изменить клиента").click();
    await select("Клиент").selectOption("second-client");
    assert.equal(await button("Сохранить клиента").count(), 0, "Смена клиента закрывает его нетронутый редактор");
    await select("Клиент").selectOption("testovyy-klient");
    // A form with unsaved changes asks before another client is opened, from the selector or the list.
    await button("Изменить клиента").click();
    await field("Название").fill("Несохранённое имя");
    await select("Клиент").selectOption("second-client");
    const leave = page.getByRole("dialog", { name: "Несохранённые изменения" });
    await leave.getByText("Изменения в форме не сохранены. Открыть другого клиента без сохранения?", { exact: true }).waitFor();
    await leave.getByRole("button", { name: "Отмена", exact: true }).click();
    assert.equal(await field("Название").inputValue(), "Несохранённое имя");
    assert.equal(await select("Клиент").inputValue(), "testovyy-klient");
    await page.getByRole("button", { name: "Открыть клиента Second Client", exact: true }).click();
    await leave.getByRole("button", { name: "Открыть без сохранения", exact: true }).click();
    await page.getByRole("region", { name: "Клиент Second Client", exact: true }).waitFor();
    assert.equal(await button("Сохранить клиента").count(), 0);
    assert.equal((await inputs("update")).filter(row => row.name === "Несохранённое имя").length, 0);
    await select("Клиент").selectOption("testovyy-klient");
    // The settlement and Jira connection forms inside the card count too; a saved form no longer asks.
    await page.getByText("Изменить настройки расчётов", { exact: true }).click();
    await field("Расчётный счёт").fill("draft-account");
    await select("Клиент").selectOption("second-client");
    await leave.getByRole("button", { name: "Отмена", exact: true }).click();
    assert.equal(await field("Расчётный счёт").inputValue(), "draft-account");
    await page.locator('select[name="contour"]').selectOption("autonomo");
    await field("Валюта расчётов").fill("EUR");
    await button("Сохранить настройки расчётов").click();
    await page.getByText("Настройки расчётов сохранены.", { exact: true }).waitFor();
    await select("Клиент").selectOption("second-client");
    await page.getByRole("region", { name: "Клиент Second Client", exact: true }).waitFor();
    assert.equal(await leave.count(), 0);
    await select("Клиент").selectOption("testovyy-klient");
    await button("Добавить подключение").click();
    await field("Имя инстанса").fill("draft-instance");
    await select("Клиент").selectOption("second-client");
    await leave.getByRole("button", { name: "Открыть без сохранения", exact: true }).click();
    await page.getByRole("region", { name: "Клиент Second Client", exact: true }).waitFor();
    await select("Клиент").selectOption("testovyy-klient");

    await button("Маршрут договоров").click();
    await button("Изменить договор").click();
    assert.equal(await field("Надбавка, ₽ за евро").inputValue(), "2");
    await field("Номер договора").fill("T-02b");
    // Small slice 2: the language of the contract's invoices — by default «по клиенту».
    assert.equal(await select("Язык счетов и документов").inputValue(), "");
    await select("Язык счетов и документов").selectOption("es");
    await button("Сохранить договор").click();
    await page.getByRole("heading", { name: "T-02b", exact: true }).waitFor();
    assert.deepEqual((await inputs("update")).at(-1), {
      kind: "contract", id: "t-02", clientId: "testovyy-klient", reference: "T-02b", paymentTermDays: 0, documentLanguage: "es",
      conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Условие договора" },
    });

    await button("Изменить договор").click();
    await select("Клиент").selectOption("second-client");
    assert.equal(await button("Сохранить договор").count(), 0, "Смена клиента закрывает редактор договора");
    await select("Клиент").selectOption("testovyy-klient");
    assert.equal(await button("Сохранить договор").count(), 0);

    await button("Ошибка сохранения").click();
    await button("Изменить договор").click();
    await field("Номер договора").fill("T-02c");
    await button("Сохранить договор").click();
    await page.getByRole("alert").getByText("Недостаточно прав для этой операции.").waitFor();
    assert.equal(await field("Номер договора").inputValue(), "T-02c");
    await button("Сменить права").click();
    assert.equal(await button("Новый договор").count(), 0);
    assert.equal(await button("Изменить договор").count(), 0);
    await page.getByRole("heading", { name: "T-02b", exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(`PASS: registry create/edit and keyboard at ${width}px, ${colorScheme}`);
  } finally {
    await page.close();
  }
}

async function verifyRegistryMatrix() {
  for (const width of [1440, 390]) {
    for (const colorScheme of ["light", "dark"]) await verifyRegistry(width, colorScheme);
  }
}

async function verifyContractAssignment() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: "UTC" });
  try {
    await page.route("https://ledger.test/work?assignment", route => route.fulfill({
      contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>',
    }));
    await page.goto("https://ledger.test/work?assignment");
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
    await page.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
    await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption("project");
    await page.getByRole("button", { name: "Маршрут времени", exact: true }).click();
    const records = page.getByRole("table", { name: "Записи времени за месяц" });
    const row = records.locator("tr").filter({ hasText: "TEST-2" });
    const detail = records.locator(".ledger-table-detail");
    await row.getByRole("button", { name: "Привязать запись", exact: true }).click({ timeout: 5000 });
    await detail.getByRole("combobox", { name: "Задача", exact: true }).selectOption('["project","task-2"]');
    const contract = detail.getByRole("combobox", { name: "Договор", exact: true });
    assert.deepEqual(await contract.getByRole("option").allTextContents(), ["Выберите договор", "T-01", "T-02"]);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await contract.selectOption("contract-2");
    await detail.getByRole("button", { name: "Сохранить привязку", exact: true }).click();
    await page.getByText("Запись привязана.", { exact: true }).waitFor();
    const single = records.locator("tr").filter({ hasText: "TEST-1" }).filter({ has: page.getByRole("button", { name: "Привязать запись" }) });
    await single.getByRole("button", { name: "Привязать запись", exact: true }).click();
    await detail.getByRole("combobox", { name: "Задача", exact: true }).selectOption('["project","task"]');
    assert.equal(await detail.getByRole("combobox", { name: "Договор", exact: true }).count(), 0);
    await detail.getByRole("button", { name: "Сохранить привязку", exact: true }).click();
    await page.waitForFunction(() => window.ledgerTestCalls.filter(([method]) => method === "assign").length === 2);
    assert.deepEqual(await page.evaluate(() => window.ledgerTestCalls
      .filter(([method]) => method === "assign").map(([, input]) => input)), [
      { instance: "fake", issueKey: "TEST-2", remoteId: "review", day: "2026-11-02", projectId: "project",
        taskId: "task-2", contractId: "contract-2" },
      { instance: "fake", issueKey: "TEST-1", remoteId: "single", day: "2026-11-02", projectId: "project", taskId: "task" },
    ]);
    await page.setViewportSize({ width: 1440, height: 960 });
    for (const [submit, method] of [["Добавить черновик", "manual"], ["Запустить таймер", "timerStart"]]) {
      if (!await page.getByRole("form", { name: "Добавить время" }).count()) {
        await page.getByRole("button", { name: "Добавить время", exact: true }).click();
      }
      const form = page.getByRole("form", { name: "Добавить время" });
      await form.getByLabel("Задача").selectOption('["project","task-2"]');
      await form.getByLabel("Договор").selectOption("contract-2");
      if (method === "manual") {
        await form.getByLabel("Дата", { exact: true }).fill("02.11.2026");
        await form.getByLabel("Длительность, минут").fill("1");
      }
      await form.getByRole("button", { name: submit }).click();
      await page.waitForFunction(name => window.ledgerTestCalls.some(([call]) => call === name), method);
      assert.equal(await page.evaluate(method => window.ledgerTestCalls.find(([name]) => name === method)?.[1].contractId, method), "contract-2");
    }
    console.log("PASS: multiple and single contract assignment");
  } finally {
    await page.close();
  }
}

const errors = [];
try {
  const assignmentOnly = process.argv.includes("--assignment-only");
  if (!assignmentOnly) await verifyRegistryMatrix();
  if (!process.argv.includes("--registry-only")) await verifyContractAssignment();
  if (!assignmentOnly && !process.argv.includes("--registry-only")) await verifyExistingScreens().catch(error => {
    if (errors.length) throw new Error(errors.join("\n"), { cause: error });
    throw error;
  });
} finally {
  await browser.close();
}

async function verifyExistingScreens() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: "UTC" });
  page.setDefaultTimeout(4000);
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://ledger.test/**", route => route.request().url() === "https://ledger.test/work"
    ? route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' })
    : route.abort());
  await page.goto("https://ledger.test/work");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true });
  const shown = text => page.getByText(text, { exact: true }).waitFor();
  const field = (label, scope = page) => scope.getByLabel(label, { exact: true });
  const calls = name => page.evaluate(method => window.ledgerTestCalls.filter(call => call[0] === method)
    .map(([, input]) => input), name);
  const form = name => page.locator("form").filter({ has: button(name) });
  const select = (name, scope = page) => scope.getByRole("combobox", { name, exact: true });
  const task = scope => select("Задача", scope).selectOption('["project","task"]');

  await heading("Клиенты").waitFor();
  await select("Клиент").selectOption("client");
  await select("Проект").selectOption("project");
  // The card lists every project of the client with its Jira key and connection (meeting tasks: ui-time).
  const projectTable = page.getByRole("table", { name: "Проекты клиента" });
  await projectTable.getByText("Синтетический проект", { exact: true }).waitFor();
  assert.deepEqual(await projectTable.locator("thead th").allTextContents(),
    ["Название", "Ключ Jira", "Подключение", "Действия"]);
  assert.deepEqual(await projectTable.locator("tbody tr").evaluateAll(rows => rows.map(row =>
    [...row.querySelectorAll("td")].slice(0, 3).map(cell => cell.textContent))),
    [["Синтетический проект", "TEST", "fake"], ["Другой проект", "TEST", "other"]]);
  await button("Маршрут договоров").click();
  await heading("Договоры").waitFor();
  // The contract card is open at once: facts, versions and rates.
  const card = page.getByRole("region", { name: "Договор T-01" });
  assert.deepEqual(await card.locator(".ledger-contract-facts div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])), [
    ["Номер", "T-01"], ["Срок оплаты", "Не указан"], ["Удержание IRPF", "Не задано"], ["Язык счетов", "По клиенту"], ["Правило пересчёта", "Курс ЦБ РФ с надбавкой 2 ₽ за евро"], ["Основание правила", "Условие\nдоговора"],
  ]);
  const versionTable = card.getByRole("table", { name: "Версии договора" });
  assert.deepEqual(await versionTable.locator("thead th").allTextContents(), ["Номер", "Дата начала", "Основание", "Подписанный файл", "Действия"]);
  await versionTable.getByRole("cell", { name: "Версия 1", exact: true }).waitFor();
  await button("Новая версия").click();
  await field("Номер версии").fill("2");
  await field("Дата начала версии").fill("2026-11-01");
  await field("Источник версии").fill("Дополнение");
  await button("Сохранить версию").click();
  await versionTable.getByRole("cell", { name: "Версия 2", exact: true }).waitFor();
  assert.deepEqual(await versionTable.locator("tbody tr").first().locator("td").evaluateAll(cells => cells.slice(0, 3).map(cell => cell.textContent)),
    ["Версия 2", "01.11.2026", "Дополнение"]);
  const [version] = await calls("add");
  assert.deepEqual({ ...version, id: undefined }, {
    id: undefined, kind: "contractVersion", contractId: "contract", version: 2, startsOn: "2026-11-01", source: "Дополнение",
  });

  await versionTable.getByRole("button", { name: "Приложить подписанный файл" }).first().click();
  await field("Подписанный файл").filter({ visible: true }).setInputFiles({
    name: "signed.txt", mimeType: "text/plain", buffer: Buffer.from("abc"),
  });
  await field("Дата подписания").filter({ visible: true }).fill("2026-11-02");
  await button("Загрузить файл").click();
  // The chosen name is on screen before the upload; the uploaded file is listed under its name with a download.
  await versionTable.getByRole("button", { name: "Открыть signed.txt", exact: true }).waitFor();
  const [, file] = await calls("add");
  assert.equal(file.versionId, version.id);
  assert.equal(file.contentBase64, "YWJj");
  const [download] = await Promise.all([page.waitForEvent("download"), button("Открыть signed.txt").click()]);
  assert.equal(download.suggestedFilename(), "signed.txt");
  assert.equal(await readFile(await download.path(), "utf8"), "abc");
  assert.deepEqual(await calls("file"), [{ id: file.id }]);

  await button("Новая ставка").click();
  await field("Тариф в минимальных единицах валюты").fill("123401");
  await field("Код валюты").fill("EUR");
  await field("Действует с").fill("2026-11-01");
  await field("Действует до (исключая)").fill("2026-11-01");
  await field("Источник ставки").fill("Дополнение");
  await button("Сохранить ставку").click();
  await shown("Окончание периода должно быть позже известной даты начала.");
  assert.equal((await calls("add")).length, 2);
  await field("Действует до (исключая)").clear();
  await button("Сохранить ставку").click();
  await shown("Ставка добавлена.");
  const rate = (await calls("add"))[2];
  assert.equal(rate.minor, "123401");
  assert.equal(rate.projectId, "project");
  assert.equal(rate.endsBefore, null);
  const rateTable = card.getByRole("table", { name: "Ставки договора" });
  assert.deepEqual(await rateTable.locator("thead th").allTextContents(), ["Проект", "Ставка", "С", "До (исключая)", "Основание", "Действия"]);
  await rateTable.getByRole("button", { name: "Закрыть ставку" }).first().click();
  await field("Действует до (исключая)").first().fill("2026-12-01");
  await button("Сохранить окончание").click();
  await shown("Период ставки закрыт.");
  assert.deepEqual(await calls("closeRate"), [{ id: rate.id, endsBefore: "2026-12-01" }]);
  const rateChecks = () => page.getByText("Проверить ставку на дату", { exact: true }).count();
  assert.equal(await rateChecks(), 1, "Блок проверки ставки после добавления и закрытия ставки");
  for (const projectChoice of ["", "other-project", "project"]) {
    await select("Проект").selectOption(projectChoice);
    await heading("Договоры").waitFor();
    assert.equal(await rateChecks(), 1, `Блок проверки ставки после выбора проекта «${projectChoice}»`);
  }
  await page.getByText("Проверить ставку на дату", { exact: true }).click();
  await page.evaluate(() => {
    const meta = Object.assign(document.createElement("meta"), { name: "color-scheme", content: "light dark", id: "d2-scheme" });
    document.head.append(meta);
    document.querySelector("main").classList.add("ledger-theme");
  });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await rateChecks(), 1, `Блок проверки ставки при ширине ${width}, тема ${colorScheme}`);
      const tariffLines = await page.getByRole("table", { name: "Ставки договора" }).locator("td", { hasText: "1\u00a0234,01\u00a0€/ч" }).first().evaluate(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
      });
      assert.equal(tariffLines, 1, `Тариф ставки в одну строку при ширине ${width}, тема ${colorScheme}`);
      const brokenWords = await page.getByRole("table", { name: "Ставки договора" }).evaluate(table => [...table.querySelectorAll("th, td")]
        .flatMap(cell => [...cell.textContent.matchAll(/[^\s]+/g)].filter(match => {
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          let offset = 0;
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (match.index < offset + node.data.length) {
              const start = match.index - offset;
              if (start + match[0].length > node.data.length) return false;
              const range = document.createRange();
              range.setStart(node, start);
              range.setEnd(node, start + match[0].length);
              return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size > 1;
            }
            offset += node.data.length;
          }
          return false;
        }).map(match => match[0])));
      assert.deepEqual(brokenWords, [], `Слова таблицы ставок не рвутся при ширине ${width}, тема ${colorScheme}`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Горизонтальная прокрутка «Договоров» при ширине ${width}, тема ${colorScheme}`);
      if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ fullPage: true,
        path: resolve(process.env.LEDGER_WORK_CAPTURE, `contracts-rate-check-${width}-${colorScheme}.png`) });
    }
  }
  await page.evaluate(() => {
    document.querySelector("#d2-scheme").remove();
    document.querySelector("main").classList.remove("ledger-theme");
  });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });

  await button("Изменить договор").click();
  await field("Номер договора").fill("T-01b");
  const source = field("Основание");
  await source.focus();
  await source.evaluate(node => node.setSelectionRange("Условие\n".length, node.value.length));
  await page.keyboard.insertText("соглашения");
  await button("Сохранить договор").click();
  await page.getByRole("heading", { name: "T-01b", exact: true }).waitFor();
  assert.deepEqual(await calls("update"), [{
    kind: "contract", id: "contract", reference: "T-01b", clientId: "client", importedArchive: "synthetic-archive",
    conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Условие\nсоглашения" },
  }]);

  console.log("PASS: edited the second line of the conversion source and kept its line break");

  await button("Ошибка сохранения").click();
  // A saved version closes its form; it opens again from «Новая версия».
  await button("Новая версия").click();
  await field("Номер версии").fill("3");
  await field("Дата начала версии").fill("2026-12-01");
  await field("Источник версии").fill("Дополнение");
  await button("Сохранить версию").click();
  await shown("Недостаточно прав для этой операции.");
  assert.equal(await page.getByText("Версия 3", { exact: true }).count(), 0);
  await button("Сменить права").click();
  await shown("Подписанные файлы доступны владельцу.");
  assert.equal(await page.getByRole("button", { name: /^Открыть .*signed/ }).count(), 0);
  assert.equal(await button("Сохранить версию").count(), 0);
  await button("Сменить права").click();
  if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ path: process.env.LEDGER_WORK_CAPTURE + "/contracts.png" });
  console.log("PASS: client and project, contract version, signed file, dated rate, access refusal");

  await button("Маршрут времени").click();
  const records = page.getByRole("table", { name: "Записи времени за месяц" });
  const record = text => records.locator("tr").filter({ hasText: text });
  await records.waitFor();
  // The screen opens on the month; the switcher reads the loaded month in Russian and pages it.
  assert.deepEqual(await calls("calendar"), [{ view: "month" }]);
  await record("TEST-2").first().waitFor();
  const monthSwitcher = page.getByRole("group", { name: "Выбрать месяц" });
  assert.equal(await monthSwitcher.locator("output").textContent(), "Ноябрь 2026");
  await monthSwitcher.getByRole("button", { name: "Следующий месяц" }).click();
  await records.waitFor();
  assert.deepEqual((await calls("calendar")).at(-1), { view: "month", anchor: "2026-12-01" });
  await monthSwitcher.getByRole("button", { name: "Предыдущий месяц" }).click();
  await records.waitFor();
  assert.deepEqual((await calls("calendar")).at(-1), { view: "month", anchor: "2026-11-01" });

  await select("Проект").selectOption("");
  await select("Клиент").selectOption("");
  const unmatched = record("TEST-3");
  await unmatched.getByText("Для этой записи нет доступной задачи с тем же ключом и экземпляром Jira.").waitFor();
  assert.equal(await unmatched.getByText("Привязать запись", { exact: true }).count(), 0);
  await select("Клиент").selectOption("client");
  await record("TEST-2").getByRole("button", { name: "Привязать запись" }).click();
  const assignment = select("Задача", page.locator(".ledger-table-detail"));
  assert.deepEqual(await assignment.getByRole("option").allTextContents(), [
    "Выберите задачу", "Задача для привязки · Синтетический проект",
  ], "Assignment must match both the full issue key and the Jira instance");
  assert.deepEqual(await calls("assign"), []);
  await assignment.selectOption('["project","task-2"]');
  await button("Сохранить привязку").click();
  await shown("Запись привязана.");
  assert.deepEqual(await calls("assign"), [
    { instance: "fake", issueKey: "TEST-2", remoteId: "review", day: "2026-11-02", projectId: "project", taskId: "task-2" },
  ]);
  console.log("PASS: Jira assignment matches full issue key and instance; no action for unmatched issue");

  await button("Добавить время").click();
  const add = page.getByRole("form", { name: "Добавить время" });
  await task(add);
  await field("Дата", add).fill("02.11.2026");
  await field("Начало, чч:мм", add).fill("10:00");
  await field("Длительность, минут", add).fill("0");
  await button("Добавить черновик").click();
  assert.equal(await field("Длительность, минут", add).evaluate(input => input.validity.rangeUnderflow), true);
  assert.deepEqual(await calls("manual"), []);
  await field("Длительность, минут", add).fill("1");
  await button("Добавить черновик").click();
  await button("Списать время").waitFor();
  const [manual] = await calls("manual");
  assert.deepEqual({ ...manual, id: undefined }, {
    id: undefined, projectId: "project", taskId: "task", startedAt: "2026-11-02T10:00:00.000Z", seconds: 60, comment: "",
  });
  await button("Списать время").click();
  await shown("Списание пока не подтверждено Jira. Проверьте его статус перед повторной отправкой.");
  await button("Проверить списание в Jira").click();
  await shown("Списание подтверждено.");
  assert.deepEqual(await calls("submit"), [{ id: manual.id }]);
  assert.deepEqual(await calls("recover"), [{ id: manual.id }]);

  await task(page.getByRole("form", { name: "Добавить время" }));
  await button("Запустить таймер").click();
  await heading("Активный таймер").waitFor();
  await button("Остановить таймер").click();
  await heading("Активный таймер").waitFor({ state: "hidden" });
  assert.deepEqual(await calls("timerStop"), [{ id: (await calls("timerStart"))[0].id }]);

  await button("Сменить доступность Jira").click();
  await shown("Jira недоступна. Данные могут быть неполными.");
  assert.ok(await button("Списать время").first().isDisabled());
  await button("Сменить доступность Jira").click();
  await button("Предупреждения Jira").click();
  await shown("Синтетический клиент: Jira не отвечает (fake): Jira не приняла почту и ключ. Данные могут быть неполными.");
  await shown("Синтетический клиент: Jira не подключена (other: нет подключения). Списания, внесённые только в Jira, в расчёт не попадут. Настройте подключение в карточке клиента на экране «Клиенты».");
  assert.equal(await page.getByText("Jira недоступна. Данные могут быть неполными.").count(), 0);
  assert.ok(await button("Списать время").first().isDisabled());

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  if (process.env.LEDGER_WORK_CAPTURE) await page.screenshot({ path: process.env.LEDGER_WORK_CAPTURE + "/time-mobile.png" });
  await button("Ошибка календаря").click();
  await button("Обновить время").click();
  await shown("Jira недоступна. Повторите попытку позже.");
  assert.deepEqual(errors, []);
  console.log("PASS: month paging, external assignment, duration boundary, timer, submit/recover, Jira outage, mobile overflow");
}
