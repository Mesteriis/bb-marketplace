import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, settingsPath } from "./stand.mjs";
import { setup } from "../server/fixture.ts";

test("Ledger native routes and settings", { timeout: 30_000 }, async t => {
  const { post, rpc, unlock } = await setup(t);
  const seed = await unlock();
  await rpc("registry.add", { token: seed, kind: "business", id: "business-test", name: "Компания проверки" });
  await rpc("registry.add", { token: seed, kind: "client", id: "client-test", businessId: "business-test", name: "Клиент проверки" });
  await rpc("registry.add", { token: seed, kind: "contract", id: "employment-test", clientId: "client-test", reference: "Трудовой договор проверки" });
  await rpc("registry.add", { token: seed, kind: "contract", id: "secondary-test", clientId: "client-test", reference: "Другой договор проверки" });
  await rpc("registry.setSettlement", { token: seed, clientId: "client-test", contractId: "employment-test",
    contour: "employment", currency: "RUB", accountId: "Т-Банк •• 0421" });
  await rpc("registry.add", { token: seed, kind: "client", id: "autonomo-test", businessId: "business-test", name: "Клиент autónomo" });
  await rpc("registry.add", { token: seed, kind: "contract", id: "services-test", clientId: "autonomo-test", reference: "Договор услуг проверки" });
  await rpc("registry.setSettlement", { token: seed, clientId: "autonomo-test", contractId: "services-test",
    contour: "autonomo", currency: "EUR", accountId: "BBVA •• 1234" });
  await rpc("registry.add", { token: seed, kind: "project", id: "employment-project", clientId: "client-test",
    name: "Проект проверки", jiraInstance: "test", jiraProjectKey: "TEST" });
  const binding = { clientId: "client-test", contractId: "employment-test", account: "Т-Банк •• 0421" };
  const csv = "id,date,amount,currency,description\nreceipt,2026-10-12,59.50,RUB,Confirmed receipt\nunrecognized,2026-10-13,88.00,RUB,Unrecognized receipt";
  const preview = await rpc("bank.previewImport", { token: seed, ...binding, csv });
  await rpc("bank.applyImport", { token: seed, ...binding, csv, confirmation: preview.token });
  await post("/owner/revoke", seed);

  const { page, errors, calls } = await openLedger(t, { post, rpc }, settingsPath);
  await page.addStyleTag({ content:`
    :root { color-scheme: light; --foreground: rgb(25, 30, 35); }
    :root.dark { color-scheme: dark; --foreground: rgb(225, 230, 235); }
    body { font-family: system-ui; }
  `});
  const switchTheme = async dark => {
    await page.evaluate(value => document.documentElement.classList.toggle("dark", value), dark);
    const roots = await page.locator(".ledger-theme").evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node);
      return [style.colorScheme, style.color];
    }));
    assert.ok(roots.length > 0);
    for (const root of roots) assert.deepEqual(root, dark ? ["dark", "rgb(225, 230, 235)"] : ["light", "rgb(25, 30, 35)"]);
  };
  assert.deepEqual(await page.evaluate(() => window.ledgerSlots), {
    sidebar: true, details: true, settings: true, threadHeader: true,
  }, "Ledger must register sidebar, right details, settings and the radar's thread header slots");
  const settings = () => page.getByRole("link", { name: "Настройки", exact: true });
  const screenshot = async name => {
    if (process.env.SCREENSHOT_DIR) {
      await page.screenshot({ path: resolve(process.env.SCREENSHOT_DIR, name + ".png"), fullPage: true });
    }
  };
  assert.equal(new URL(page.url()).pathname, settingsPath);
  await page.getByRole("heading", { name: "Конфигурация Ledger" }).waitFor();
  const variables = page.locator("details").filter({ hasText: "Серверные переменные" });
  assert.equal(await variables.evaluate(details => details.open), false);
  await variables.locator("summary").click();
  await page.getByText("LEDGER_OWNER_VERIFIER_SHA256", { exact: true }).waitFor();
  await variables.locator("summary").click();
  await screenshot("ledger-workspace-settings");
  await switchTheme(true);
  await page.evaluate(path => {
    history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, workspacePath);
  await page.getByLabel("Ключ доступа").waitFor();
  await switchTheme(true);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.locator("#body").getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  const overview = page.getByRole("main", { name: "Обзор", exact: true });
  // The only autónomo client is chosen by itself; this walk starts from the overview of all clients.
  await page.waitForFunction(() => document.querySelector('[aria-label="Контекст расчётов"] select')?.value === "autonomo-test");
  await overview.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Клиент", exact: true }).selectOption("");
  await overview.getByRole("heading", { name: "Последние события" }).waitFor();
  // Without a client the overview names the choice in one line and keeps the last events.
  await overview.getByText("Выберите клиента и договор в строке над разделом, чтобы увидеть обзор месяца.", { exact: true }).waitFor();
  assert.equal(await overview.locator(".ledger-overview").evaluate(node => getComputedStyle(node).display), "grid");
  assert.equal(await overview.getByRole("heading", { name: "Обзор", exact: true }).count(), 1);
  assert.equal(await overview.getByText("Готово", { exact: true }).count(), 0);
  assert.equal(await overview.getByText("Период не выбран", { exact: true }).count(), 0);
  assert.equal(await overview.getByText("История резервных копий недоступна.", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Детали", exact: true }).click();
  assert.equal(await settings().locator('[data-icon="Settings"]').count(), 1);
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  assert.equal(await nav.getByText("Перенос MacTower").count(), 0);
  assert.equal(await page.locator("#body .ledger-sidebar").count(), 0);
  const clients = nav.getByRole("button", { name: "Клиенты", exact: true });
  assert.equal(await clients.locator('[data-icon="UserRound"]').count(), 1);
  const expensesNav = nav.getByRole("button", { name: "Расходы и компенсации", exact: true });
  const general = page.getByRole("tab", { name: "Общие", exact: true });
  const newExpense = page.locator("#body").getByRole("button", { name: "Новый расход", exact: true });
  await expensesNav.click();
  await general.click();
  await newExpense.click();
  await page.getByLabel("База", { exact: true }).waitFor();
  await clients.click();
  assert.equal(new URL(page.url()).pathname, workspacePath + "/clients");
  await page.locator("#body").getByRole("heading", { name: "Клиенты", exact: true }).waitFor();
  await page.locator("#right").getByText("Клиенты", { exact: true }).waitFor();
  const pickClient = id => page.locator("#body").getByRole("combobox", { name: "Клиент", exact: true }).selectOption(id);
  const pickEmployment = () => page.getByRole("region", { name: "Расчёты по договору" })
    .getByRole("combobox", { name: "Договор", exact: true }).selectOption("employment-test");
  await pickClient("client-test");
  await pickEmployment();
  await page.locator("#right").getByText("Клиент проверки", { exact: true }).waitFor();
  await page.getByRole("heading", { name: "Документы по трудовому договору" }).waitFor();
  await page.getByText("Добавить документ", { exact: true }).press("Enter");
  await page.locator('select[name="contract"]').selectOption("employment-test");
  await page.getByLabel("Год документа").fill("2026");
  await page.getByLabel("Месяц документа").selectOption("10");
  const original = Buffer.from("%PDF-1.7\nSynthetic payroll original\n%%EOF");
  await page.getByLabel("Оригинал документа").setInputFiles({ name: "payroll-test.pdf", mimeType: "application/pdf", buffer: original });
  await page.getByRole("button", { name: "Загрузить", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать payroll-test.pdf" }).click();
  assert.deepEqual(await readFile(await (await download).path()), original);
  const yearFilter = page.getByLabel("Год для фильтра");
  await yearFilter.fill("2025");
  await page.getByText("По выбранным фильтрам документов нет.").waitFor();
  await yearFilter.clear();
  await page.getByRole("button", { name: "Скачать payroll-test.pdf" }).waitFor();
  await expensesNav.click();
  await newExpense.click();
  await page.getByLabel("Сумма расхода", { exact: true }).waitFor();
  assert.equal(await general.count(), 0);
  await clients.click();
  await pickClient("autonomo-test");
  await page.locator("#right").getByText("Клиент autónomo", { exact: true }).waitFor();
  assert.equal(await page.getByText("payroll-test.pdf", { exact: true }).count(), 0);
  await expensesNav.click();
  await general.click();
  await newExpense.click();
  await page.getByLabel("База", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Открыть входящие документы" }).click();
  // Incoming documents keep their own «Расходы проекта / Общие расходы» choice.
  await page.getByRole("tab", { name: "Общие расходы", exact: true }).click();
  await page.getByLabel("Расход для документа").waitFor();
  await nav.getByRole("button", { name: "Банковская сверка", exact: true }).press("Enter");
  await page.getByRole("region", { name: "Банковская сверка" }).getByText("BBVA •• 1234", { exact: true }).waitFor();
  await clients.press("Enter");
  await pickClient("client-test");
  await pickEmployment();
  await screenshot("ledger-workspace-payroll");
  await nav.getByRole("button", { name: "Договоры", exact: true }).click();
  await page.locator("#body").getByRole("heading", { name: "Договоры", exact: true }).waitFor();
  await page.locator("#right").getByText("Клиент проверки", { exact: true }).waitFor();
  await page.goBack();
  await page.locator("#body").getByRole("heading", { name: "Клиенты", exact: true }).waitFor();
  const details = page.locator("#right section");
  const openDetails = await details.elementHandle();
  await switchTheme(false);
  await switchTheme(true);
  assert.equal(await openDetails.evaluate(element => element.isConnected), true);
  assert.equal(await clients.getAttribute("aria-current"), "page");
  await page.locator("#right").getByText("Клиент проверки", { exact: true }).waitFor();
  assert.equal(calls.unlocks, 1);
  assert.ok(calls.protected > 0);
  await nav.getByRole("button", { name: "Банковская сверка", exact: true }).press("Enter");
  assert.equal(await page.getByRole("combobox", { name: "Договор", exact: true }).inputValue(), "employment-test");
  // An employment contract reconciles salary: both receipts wait without a payslip; the confirmed one is marked
  // as October's salary, the other stays undecided.
  await page.getByRole("button", { name: "Все месяцы" }).click();
  const operationsTable = page.getByRole("table", { name: "Поступления без листка" });
  await operationsTable.getByRole("button", { name: "Отметить поступление 12.10.2026 как зарплату" }).click();
  await operationsTable.getByRole("group", { name: "Месяц зарплаты" }).getByText("Октябрь 2026", { exact: true }).waitFor();
  await operationsTable.getByRole("button", { name: "Отметить", exact: true }).click();
  await page.getByText("Отмечено: зарплата за октябрь 2026.").waitFor();
  assert.equal(await operationsTable.locator("tbody tr").filter({ hasText: "Confirmed receipt" }).getByText("Зарплата за октябрь 2026").count(), 1);
  assert.equal(await operationsTable.locator("tbody tr").filter({ hasText: "Unrecognized receipt" }).locator(".ledger-badge").filter({ hasText: "Зарплата за" }).count(), 0);
  await nav.getByRole("button", { name: "Обзор", exact: true }).press("Enter");
  const months = page.getByRole("group", { name: "Расчётный месяц" });
  const names = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  const shownIndex = async () => {
    const [name, year] = (await months.locator("output").textContent()).split(" ");
    return Number(year) * 12 + names.indexOf(name);
  };
  const target = 2026 * 12 + 9;
  for (let step = 0; step < 60 && await shownIndex() !== target; step++) {
    await months.getByRole("button", { name: await shownIndex() > target ? "Предыдущий месяц" : "Следующий месяц" }).click();
  }
  assert.equal(await months.locator("output").textContent(), "Октябрь 2026");
  // The employment overview: the salary receipt counts as received.
  const cash = page.getByRole("figure", { name: "Движение денег" });
  const chart = cash.getByRole("table");
  await chart.getByRole("row", { name: /Октябрь/ }).getByText(/59,50/).waitFor();
  const totals = page.getByRole("region", { name: "Итоги месяца · RUB" });
  await totals.getByText(/59,50/).first().waitFor({ timeout: 1500 });
  assert.equal(await totals.getByText(/88,00/).count(), 0);
  assert.equal(await cash.locator(".ledger-bar-plot").count(), 1);
  const pending = page.getByRole("region", { name: "Ближайшие сверки", exact: true });
  // The undecided receipt does not look like salary: it stays on the reconciliation screen, not in the follow-ups.
  await pending.waitFor({ timeout: 1500 });
  assert.equal(await pending.getByText("Поступления без листка").count(), 0);
  assert.equal(await pending.getByText(/88,00/).count(), 0);
  assert.equal(await pending.getByText(/Встречи|Закрытие/).count(), 0);

  assert.equal(await chart.getByText(/88,00/).count(), 0);
  assert.ok(await page.locator('.ledger-bar[data-series="received"]').count() > 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), true);
  await switchTheme(false);
  await switchTheme(true);
  await switchTheme(false);
  await page.locator("#right").getByText("Клиент проверки", { exact: true }).waitFor();
  assert.equal(calls.unlocks, 1);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Ledger ${width}px`);
    await screenshot(`ledger-workspace-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // The client card leads to the businesses in the plugin settings; the settings lead back to the app.
  await clients.click();
  await page.locator("#body").getByRole("link", { name: "Изменить предпринимателя", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, settingsPath);
  await page.getByRole("heading", { name: "Предприниматели", exact: true }).waitFor();
  await page.getByRole("button", { name: "← В «Макош Расчёты»", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, workspacePath + "/overview");
  await settings().click();
  assert.equal(new URL(page.url()).pathname, settingsPath);
  await page.getByRole("heading", { name: "Конфигурация Ledger" }).waitFor();
  // The Jira section comes with its loaded connections.
  await page.getByRole("heading", { name: "Подключения Jira", exact: true }).waitFor();
  // With the archive open the settings end with both official sources' state (rates history slice).
  await page.getByRole("heading", { name: "Официальные курсы", exact: true }).waitFor();
  assert.deepEqual(await page.locator(".ledger-settings-section > h2").allTextContents(), ["Доступ", "Предприниматели", "Подключения Jira", "Официальные курсы"]);
  const business = page.getByRole("region", { name: "Компания проверки · autónomo, Трудовой контур" });
  await business.getByLabel("Часовой пояс учёта времени", { exact: true }).waitFor();
  await business.getByLabel("Банк", { exact: true }).fill("Учебный банк");
  await business.getByRole("button", { name: "Сохранить предпринимателя" }).click();
  await business.getByText("Запись сохранена.", { exact: true }).waitFor();
  await switchTheme(false);
  await page.goBack();
  await page.locator("#right").getByText("Клиент проверки", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await page.getByLabel("Ключ доступа").waitFor();
  assert.equal(await page.locator("#right").getByText("Клиент проверки", { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: native slots, settings navigation, protected client details, one session across routes, live theme cascade across slots, details cleared on logout");
});

test("Доверенная сессия BB открывает Ledger без кнопки выхода", async t => {
  const { post, rpc } = await setup(t);
  const { page, errors } = await openLedger(t, { post, rpc, trusted: true });
  const nav = page.getByRole("navigation", { name: "Разделы Ledger" });
  await nav.waitFor();
  await page.getByRole("main", { name: "Обзор", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Выйти", exact: true }).count(), 0);
  assert.equal(await page.getByLabel("Ключ доступа").count(), 0);
  await nav.getByRole("button", { name: "Клиенты", exact: true }).click();
  await page.getByRole("main", { name: "Клиенты", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Выйти", exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
