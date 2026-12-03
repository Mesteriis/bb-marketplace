import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerExpenseRoutes } from "../../src/adapters/bb/expenses/routes.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";

const here = dirname(fileURLToPath(import.meta.url));
assert.ok(existsSync(resolve(here, "../../src/ui/expense-reconciliation/index.ts")), "Экраны расходов, документов и сверки ещё не реализованы");
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const bundle = await build({
  entryPoints: [resolve(here, "stand.mjs")],
  bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const db = new Database(":memory:");
db.exec("CREATE TABLE imported_invoices (archive TEXT, year INTEGER, number INTEGER, currency TEXT, minor TEXT)");
db.exec("INSERT INTO imported_invoices VALUES ('test',2026,1,'EUR','5000')");
const reconciliation = createReconciliation(db);
const projectId = "autoname-test";
const threadId = "test-thread";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA3sAAAAASUVORK5CYII=", "base64");
const host = createFakePluginHost({ pluginId: "makosh-ledger" });
const archive = registerExpenseRoutes(host.bb, ({ projectId: target, context }) =>
  [projectId, "_general"].includes(target) && context.experimental_caller.kind === "client", {
  telegramSession: () => "synthetic-browser-session",
  authorizeTelegramThread: scope => scope.projectId === projectId && scope.threadId === threadId,
});
const mailHit = { id: "message-1", accountId: "test-mail", subject: "Тестовое письмо", date: null };
host.harness.sdk.stub("plugins.callRpc", async ({ pluginId, method, input, outputSchema }) => {
  assert.equal(pluginId, "makosh-mail");
  if (method === "plugin_messages_search") {
    assert.equal(input.accountId, "test-mail");
    if (input.query === "has:attachment чек") throw new Error("Mail grant revoked");
    return outputSchema.parse({ messages: [mailHit], nextCursor: null });
  }
  assert.equal(method, "plugin_message_read");
  assert.equal(input.messageId, mailHit.id);
  return outputSchema.parse({ ...mailHit, attachments: [{ name: "test.png", size: png.length, type: "image/png" }] });
});
host.harness.sdk.stub("threads.get", async () => ({ id: threadId, projectId }));
host.harness.sdk.stub("threads.send", async () => ({ ok: true, delivery: "sent", messageSequence: 1 }));
const call = (action, input) => host.harness.behavior.callRpc(action, input);
const opens = [];
const compensationRequests = [];
const reasons = [];
let sourceConfirmation;
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("bank", (action, ...args) => {
    if (action !== "confirm") return reconciliation[action](...args);
    reasons.push(args[4]);
    return reconciliation.confirm(...args.slice(0, 4));
  });
  await page.exposeFunction("confirmCompensation", input => {
    compensationRequests.push(input);
    if (compensationRequests.length === 1) throw new Error("Подтверждение отклонено.");
    sourceConfirmation = { ...input, status: "confirmed" };
  });
  await page.exposeFunction("readCompensation", () => sourceConfirmation);
  await page.exposeFunction("expenseRpc", async (action, input) => {
    const value = await call(action, input);
    if (value?.status === "telegram_pending") {
      await host.harness.behavior.callAgentTool("ledger_expense_telegram_result", {
        requestId: value.requestId, result: { messages: [{ id: "42", date: 1795478400 }], next: null },
      }, { projectId, threadId });
    }
    return value;
  });
  await page.exposeFunction("openOriginal", id => {
    const original = [...archive.readOriginals(projectId)].find(item => item.id === id);
    assert.ok(original);
    assert.deepEqual(original.bytes, png);
    opens.push(id);
  });
  await page.route("http://localhost/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("http://localhost/");
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addStyleTag({ content: `
    :root { color-scheme: light dark; background: Canvas; color: CanvasText }
    body { margin: 0; font: 15px/1.5 system-ui, sans-serif }
    main { display: grid; gap: 20px; padding: 16px; max-width: 1100px; margin: auto }
    .project-fixture:not([hidden]) { display: grid; gap: 20px }
  ` });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const shown = name => page.getByText(name, { exact: true }).waitFor();

  // «Новый расход» opens the form; the table is the month's.
  await page.getByText("За ноябрь 2026 расходов нет.", { exact: true }).waitFor();
  await button("Новый расход").click();
  await label("Поставщик").fill("Тестовый поставщик");
  await label("Дата расхода").fill("2026-11-24");
  await label("Сумма расхода").fill("0");
  await label("Основание").fill("Подписка по чеку");
  await button("Сохранить расход").click();
  await page.getByRole("alert").filter({ hasText: "положительную сумму расхода" }).waitFor();
  assert.deepEqual(await call("expense_list", { projectId }), []);
  await label("Сумма расхода").fill("19.07");
  await button("Сохранить расход").click();
  await shown("Расход сохранён.");
  assert.deepEqual(await call("expense_list", { projectId }), [{
    id: "expense-1", projectId: "autoname-test", supplier: "Тестовый поставщик",
    date: "2026-11-24", minor: "1907", currency: "EUR", category: "other", basis: "Подписка по чеку",
  }]);
  await label("Расход для документа").selectOption("expense-1");
  const file = { name: "test.png", mimeType: "image/png", buffer: png };
  await label("Файл оригинала").setInputFiles(file);
  await button("Приложить оригинал").click();
  await shown("Оригинал приложен.");
  const [manual] = [...archive.readOriginals(projectId)];
  assert.deepEqual(manual.provenance, { kind: "manual", verification: "manual" });
  await label("Документ").selectOption(manual.id);
  await button("Открыть оригинал").click();
  await shown("Оригинал открыт.");
  assert.deepEqual(opens, [manual.id]);

  await label("Запрос").fill("чек");
  await button("Найти документы").click();
  await page.getByRole("alert").filter({ hasText: "Поиск или вложение Mail недоступны." }).waitFor();
  await label("Запрос").fill("счёт");
  await button("Найти документы").click();
  await button("Тестовое письмо").click();
  await button("test.png · 68 Б").click();
  await label("Файл оригинала").setInputFiles(file);
  await button("Приложить оригинал").click();
  await shown("Оригинал приложен.");
  assert.deepEqual([...archive.readOriginals(projectId)].find(item => item.provenance.kind === "mail")?.provenance, {
    kind: "mail", accountId: "test-mail", messageId: "message-1", attachmentIndex: 0, verification: "metadata_match",
  });

  await label("Источник поиска").selectOption("telegram");
  await label("Дата с").fill("2026-11-01");
  await label("Дата по").fill("2026-11-30");
  await button("Найти документы").click();
  await button("Проверить результаты Telegram").click();
  await button("Сообщение 42").click();
  await label("Файл оригинала").setInputFiles(file);
  await button("Приложить оригинал").click();
  await shown("Оригинал приложен.");
  assert.deepEqual([...archive.readOriginals(projectId)].find(item => item.provenance.kind === "telegram")?.provenance,
    { kind: "telegram", chatId: "-123", messageId: "42", verification: "manual" });

  // The compensation is a row state with its action: «Сверить чек» opens the check under the row.
  const projectTable = page.locator(".project-fixture").getByRole("table", { name: "Расходы за ноябрь 2026" });
  await projectTable.getByText("Ждёт подтверждения", { exact: true }).waitFor();
  await button("Сверить чек").click();
  await label("Сумма по чеку").fill("19.06");
  await button("Подтвердить чек").click();
  await page.getByRole("alert").filter({ hasText: "Сумма отличается от чека." }).waitFor();
  assert.deepEqual(compensationRequests, []);
  await label("Сумма по чеку").fill("19.07");
  await button("Подтвердить чек").click();
  await page.getByRole("alert").filter({ hasText: "Подтверждение отклонено." }).waitFor();
  assert.equal(await projectTable.getByText("Подтверждена", { exact: true }).count(), 0);
  await button("Подтвердить чек").click();
  await page.waitForFunction(async () => Boolean(await window.readCompensation()) && [...document.querySelectorAll("button")]
    .some(node => node.textContent === "Подтвердить чек" && !node.matches(":disabled")));
  assert.equal(await projectTable.getByText("Подтверждена", { exact: true }).count(), 0);
  await button("Обновить компенсации на стенде").click();
  await projectTable.getByText("Подтверждена", { exact: true }).waitFor();
  assert.equal(await button("Сверить чек").count(), 0);
  // The original opens from its row with the same request as on the documents screen.
  await projectTable.getByRole("button", { name: "Открыть оригинал test.png" }).first().click();
  assert.equal(opens.at(-1), manual.id);
  assert.deepEqual(compensationRequests, Array(2).fill({
    projectId, expenseId: "expense-1", receiptId: manual.id, minor: "1907", currency: "EUR",
  }));

  const csv = amount => ({ name: "statement.csv", mimeType: "text/csv", buffer: Buffer.from(
    "id,date,amount,currency,description\nbank-1,2026-11-28," + amount + ",EUR,Поступление") });
  // One flow: the account on top, operations read at once, the statement upload behind a button.
  await page.getByText("Несверенных операций по счёту нет.", { exact: true }).waitFor();
  await button("Загрузить выписку").click();
  await label("Выписка CSV").setInputFiles(csv("20.00"));
  await button("Просмотреть выписку").click();
  await shown("Новые: 1 · Повторы: 0");
  await button("Импортировать выписку").click();
  await shown("Выписка импортирована.");
  await button("Просмотреть выписку").click();
  await shown("Новые: 0 · Повторы: 1");
  assert.ok(await button("Импортировать выписку").isDisabled());
  await label("Выписка CSV").setInputFiles(csv("30.00"));
  await button("Просмотреть выписку").click();
  await shown("Конфликт идентификаторов: bank-1");
  assert.ok(await button("Импортировать выписку").isDisabled());

  const operationsTable = page.getByRole("table", { name: "Операции к сверке" });
  assert.deepEqual(await operationsTable.locator("tbody tr").first().locator("td").evaluateAll(cells => cells.slice(0, 5).map(cell => cell.textContent)),
    ["28.11.2026", "Поступление", "20,00\u00a0€", "—", "—"]);
  await operationsTable.getByRole("button", { name: /^Сопоставить операцию 28\.11\.2026/ }).click();
  await label("Счёт к оплате").selectOption({ label: "Тестовый счёт" });
  await button("Просмотреть связь").click();
  const payment = page.locator("details").filter({ hasText: "Платёж · 2026-11-28" });
  const remaining = payment.locator("dt").filter({ hasText: "Остаток по счёту" }).locator("+ dd");
  await payment.locator("summary").click();
  assert.equal(await remaining.textContent(), "30,00 EUR");
  await shown("Расхождение: 30,00 EUR");
  assert.ok(await button("Подтвердить связь").isDisabled());
  assert.deepEqual(reasons, []);
  await label("Комиссия банка").fill("1.50");
  await button("Просмотреть связь").click();
  await shown("Частичная оплата");
  if (await payment.getAttribute("open") === null) {
    await payment.locator("summary").click();
  }
  assert.equal(await remaining.textContent(), "28,50 EUR");
  await shown("Расхождение: 30,00 EUR");
  assert.ok(await button("Подтвердить связь").isDisabled());
  assert.deepEqual(reasons, []);
  await label("Причина расхождения").selectOption("partial_payment_with_fee");
  await button("Подтвердить связь").click();
  await shown("Операция сверена.");
  assert.deepEqual(reasons, ["partial_payment_with_fee"]);
  assert.deepEqual(reconciliation.balance({ archive: "test", year: 2026, number: 1 }), {
    currency: "EUR", totalMinor: "5000", netMinor: "2000", feeMinor: "150", paidMinor: "2150", remainingMinor: "2850",
  });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Горизонтальная прокрутка при ширине ${width}`);
    if (process.env.UI_SCREENSHOTS) await page.screenshot({ path: resolve(process.env.UI_SCREENSHOTS, `ledger-${width}.png`), fullPage: true });
  }
  await page.getByRole("tab", { name: "Общие расходы" }).click();
  assert.equal(await page.getByRole("tab", { name: "Общие расходы" }).getAttribute("aria-selected"), "true");
  const generalScreen = page.getByRole("region", { name: "Общие расходы" });
  await generalScreen.getByText("За ноябрь 2026 расходов нет.", { exact: true }).waitFor();
  await generalScreen.getByRole("button", { name: "Новый расход" }).click();
  const form = page.locator("form").filter({ has: page.getByLabel("База", { exact: true }) });
  const field = name => form.getByLabel(name, { exact: true });
  await field("Поставщик").fill("Тестовая gestoría");
  await field("Категория").selectOption("accountant");
  await field("Дата расхода").fill("2026-11-30");
  await field("Основание").fill("Абонентская плата");
  assert.deepEqual(await field("Ставка IVA").locator("option").allTextContents(), ["0 %", "4 %", "10 %", "21 %"]);
  await field("Ставка IVA").selectOption("10");
  await field("База").fill("70.05");
  assert.equal(await field("IVA").inputValue(), "7.01");
  assert.equal(await field("Сумма").inputValue(), "77.06");
  const generalCurrency = field("Валюта");
  await generalCurrency.clear();
  assert.deepEqual(errors, [], "Очистка валюты не должна прерывать рендер");
  assert.equal(await field("Сумма").inputValue(), "");
  for (const [letter, currency, total] of [["U", "U", ""], ["S", "US", ""], ["D", "USD", "77.06"]]) {
    await generalCurrency.pressSequentially(letter);
    assert.equal(await generalCurrency.inputValue(), currency);
    assert.equal(await field("База").inputValue(), "70.05");
    assert.equal(await field("Сумма").inputValue(), total);
  }
  for (const unsupported of ["XXX", "ZZZ"]) {
    await generalCurrency.clear();
    await generalCurrency.pressSequentially(unsupported);
    assert.equal(await field("Сумма").inputValue(), "");
    await form.getByRole("button", { name: "Сохранить расход" }).click();
    assert.equal(await generalCurrency.evaluate(input => input.validationMessage), "Укажите поддерживаемый код валюты.");
    assert.equal(await field("База").inputValue(), "70.05");
    await field("Поставщик").fill("Тестовый поставщик");
    assert.equal(await generalCurrency.evaluate(input => input.validationMessage), "Укажите поддерживаемый код валюты.");
    assert.deepEqual(await call("expense_list", { projectId: "_general" }), []);
  }
  await generalCurrency.clear();
  await generalCurrency.pressSequentially("USD");
  await field("База").clear();
  await field("База").pressSequentially("70.");
  assert.equal(await field("Сумма").inputValue(), "");
  await form.getByRole("button", { name: "Сохранить расход" }).click();
  assert.equal(await field("База").evaluate(input => input.validationMessage), "Проверьте точность и формат суммы.");
  await field("База").pressSequentially("05");
  await field("IVA").clear();
  await field("IVA").pressSequentially("7.x");
  assert.equal(await field("Сумма").inputValue(), "");
  await form.getByRole("button", { name: "Сохранить расход" }).click();
  assert.equal(await field("IVA").evaluate(input => input.validationMessage), "Проверьте точность и формат суммы.");
  await field("IVA").fill("7.00");
  assert.equal(await field("Сумма").inputValue(), "77.05");
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Горизонтальная прокрутка при ширине ${width} и теме ${colorScheme}`);
      if (process.env.UI_SCREENSHOTS) await page.screenshot({
        path: resolve(process.env.UI_SCREENSHOTS, `ledger-general-${colorScheme}-${width}.png`), fullPage: true,
      });
    }
  }
  await form.getByRole("button", { name: "Сохранить расход" }).click();
  await form.getByRole("status").filter({ hasText: "Расход сохранён." }).waitFor();
  const [saved] = await call("expense_list", { projectId: "_general" });
  assert.deepEqual(saved.vat, { baseMinor: "7005", rate: "10", vatMinor: "700" });
  assert.equal(saved.minor, "7705");
  assert.equal(saved.currency, "USD");
  assert.equal(await field("База").inputValue(), "");
  const generalRow = generalScreen.locator("tbody tr").filter({ hasText: "Абонентская плата" });
  const nb = "\u00a0";
  assert.deepEqual(await generalRow.locator("td").evaluateAll(cells => cells.slice(0, 7).map(cell => cell.textContent)),
    ["30.11.2026", "Тестовый поставщикАбонентская плата", "Бухгалтер", `77,05${nb}$`, `70,05${nb}$ · 10 % · 7,00${nb}$`, "—", "—"]);
  assert.equal(await generalScreen.getByRole("button", { name: "Сверить чек" }).count(), 0);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Горизонтальная прокрутка списка общих расходов при ширине ${width} и теме ${colorScheme}`);
      if (process.env.UI_SCREENSHOTS) await generalRow.screenshot({
        path: resolve(process.env.UI_SCREENSHOTS, `general-expense-row-${colorScheme}-${width}.png`),
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "Расходы проекта" }).click();
  const projectRow = projectTable.locator("tbody tr").filter({ hasText: "Подписка по чеку" }).first();
  assert.deepEqual(await projectRow.locator("td").evaluateAll(cells => cells.slice(0, 7).map(cell => cell.textContent)),
    ["24.11.2026", "Тестовый поставщикПодписка по чеку", "Прочее", `19,07${nb}€`, "—", "Открыть", "Подтверждена"]);
  await label("Поставщик").fill("Тестовый поставщик");
  await label("Дата расхода").fill("2026-11-24");
  await label("Основание").fill("Подписка по чеку");
  const projectAmount = label("Сумма расхода");
  const projectCurrency = label("Валюта");
  await projectAmount.clear();
  await projectAmount.pressSequentially("19.x");
  await button("Сохранить расход").click();
  assert.equal(await projectAmount.evaluate(input => input.validationMessage), "Проверьте точность и формат суммы.");
  await projectAmount.fill("19.07");
  for (const unsupported of ["US", "XXX", "ZZZ"]) {
    await projectCurrency.clear();
    await projectCurrency.pressSequentially(unsupported);
    await button("Сохранить расход").click();
    assert.equal(await projectCurrency.evaluate(input => input.validationMessage), "Укажите поддерживаемый код валюты.");
    assert.equal(await projectAmount.inputValue(), "19.07");
    assert.equal((await call("expense_list", { projectId }))[0].currency, "EUR");
  }
  await projectCurrency.clear();
  await projectCurrency.pressSequentially("USD");
  assert.equal(await projectAmount.inputValue(), "19.07");
  await button("Сохранить расход").click();
  await shown("Расход сохранён.");
  assert.equal((await call("expense_list", { projectId }))[0].currency, "USD");
  assert.deepEqual(errors, []);
  console.log("PASS Chromium: согласованная компенсация по чеку, обязательная причина расхождения, расход, ручной оригинал, поиск Mail/Telegram и отказ доступа, повтор CSV, конфликт, частичная оплата с комиссией, общие расходы и редактируемый IVA, ширины 1440/390 в светлой и тёмной темах.");
} finally {
  await browser.close();
  db.close();
  await host.harness.lifecycle.dispose();
}
