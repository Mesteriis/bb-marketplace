import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerExpenseRoutes } from "../../src/adapters/bb/expenses/routes.ts";
import { registerExpenseMarks } from "../../src/adapters/bb/composition/expense-marks.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";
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
const storage = host.bb.storage.database();
const hostDb = { exec: sql => storage.exec(sql), prepare: sql => storage.prepare(sql) };
createImporter(hostDb, ".");
registerRegistryRoutes(host.bb, () => ({ id: "owner", role: "owner" }));
createReconciliation(hostDb);
const marks = registerExpenseMarks(host.bb, hostDb, openExpenseStore(storage));
const archive = registerExpenseRoutes(host.bb, ({ projectId: target, context }) =>
  [projectId, "second-test", "_general"].includes(target) && context.experimental_caller.kind === "client", {
  telegramSession: () => "synthetic-browser-session",
  authorizeTelegramThread: scope => scope.projectId === projectId && scope.threadId === threadId,
  locked: marks.locked,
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
// Synthetic rows of a second project in every compensation state the screen draws.
for (const row of [
  { kind: "business", id: "business", name: "Учебное дело" },
  { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
  { kind: "contract", id: "deal", clientId: "client-k", reference: "Учебный договор" },
  { kind: "project", id: projectId, clientId: "client-k", name: "Autoname" },
  { kind: "project", id: "second-test", clientId: "client-k", name: "Второй проект" },
]) await call("registry.add", row);
const seeded = (id, supplier, date, minor) => ({ projectId: "second-test", id, supplier, category: "other", date, minor,
  currency: "EUR", basis: `Учебная трата ${id}` });
for (const value of [seeded("plain", "Учебная канцелярия", "2026-11-02", "1250"), seeded("billed", "Учебная поездка", "2026-11-10", "45000"),
  seeded("paid", "Учебный хостинг", "2026-11-05", "24000"), seeded("manual", "Учебная связь", "2026-11-12", "3990")]) {
  await call("expense_save", value);
}
for (const id of ["billed", "paid", "manual"]) await call("expenses.requestCompensation", { projectId: "second-test", expenseId: id, clientId: "client-k" });
// Expenses of another client, seen in client К's context: their client stays as it is when the owner corrects them.
await call("registry.add", { kind: "client", id: "client-m", businessId: "business", name: "Клиент М" });
for (const value of [seeded("other-paid", "Учебный перевод", "2026-11-03", "7000"), seeded("other-due", "Учебный курьер", "2026-09-15", "1500")]) {
  await call("expense_save", value);
  await call("expenses.requestCompensation", { projectId: "second-test", expenseId: value.id, clientId: "client-m" });
}
await call("expenses.settleCompensation", { projectId: "second-test", expenseId: "other-paid", way: "separate", on: "2026-11-20" });
openBillingStore(hostDb);
// Calculations and the issued invoice as Ledger stores them (small slice 19: the invoice catalog reads them for the
// choice «в составе счёта»).
const sha = value => createHash("sha256").update(value).digest("hex");
const claim = (month, expenseId) => {
  const expense = { billed: seeded("billed", "Учебная поездка", "2026-11-10", "45000"), paid: seeded("paid", "Учебный хостинг", "2026-11-05", "24000") }[expenseId];
  const calculation = { kind: "calculated_direct", month, contractId: "deal", versionId: "deal-v1", currency: "EUR", lines: [],
    compensations: [{ projectId: "second-test", expenseId, eurMinor: expense.minor, basis: expense.basis, expense, originals: [] }],
    servicesMinor: "0", compensationMinor: expense.minor, totalMinor: expense.minor };
  return JSON.stringify({ contractId: "deal", month, version: 1, calculation, digest: sha(JSON.stringify(calculation)), closedBy: "ledger-owner",
    closedAt: `${month}-28T09:00:00.000Z`, confirmationId: null });
};
hostDb.prepare("INSERT INTO ledger_billing_versions VALUES (?, ?, ?, ?)").run("deal", "2026-11", 1, claim("2026-11", "billed"));
hostDb.prepare("INSERT INTO ledger_billing_versions VALUES (?, ?, ?, ?)").run("deal", "2026-10", 1, claim("2026-10", "paid"));
const pdf = Buffer.from("%PDF");
hostDb.prepare("INSERT INTO ledger_billing_documents VALUES (?, ?, ?, ?, ?, ?)").run("deal", "2026-10", 1, 1, JSON.stringify({ contractId: "deal",
  month: "2026-10", version: 1, kind: "issued", name: "invoice-3.pdf", number: "3", issuedOn: "2026-10-31", channel: "Электронная почта", reference: "REF-3",
  revision: 1, sha256: sha(pdf), bytes: pdf.length, recordedBy: "ledger-owner", recordedAt: "2026-10-31T10:00:00.000Z" }), pdf);
hostDb.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)").run("bank", "in-1", "2026-11-20", "24000", "EUR", "Учебное поступление");
hostDb.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("bank", "in-1", "test", 2026, "3", "24000", "0", "t",
  JSON.stringify({ balance: { remainingMinor: "0" }, issued: { contractId: "deal", month: "2026-10", version: 1, revision: 1, sha256: "0".repeat(64) } }));
const opens = [];
const reasons = [];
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
    .project-fixture > button { justify-self: start }
  ` });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  const shown = name => page.getByText(name, { exact: true }).waitFor();

  // «Новый расход» opens the form in the chosen project's tab; the table is the month's.
  const screen = page.getByRole("region", { name: "Расходы и компенсации" });
  await screen.getByText("За ноябрь 2026 расходов нет.", { exact: true }).waitFor();
  assert.deepEqual(await page.getByRole("tab").allTextContents(), ["Все", "Общие", "Autoname", "Второй проект"]);
  await button("Новый расход").click();
  assert.equal(await label("Где учитывать").inputValue(), projectId);
  assert.equal(await label("Компенсирует клиент").inputValue(), "client-k");
  await label("Компенсирует клиент").selectOption("");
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
  const [first] = await call("expense_list", { projectId });
  assert.deepEqual(first, {
    id: first.id, projectId: "autoname-test", supplier: "Тестовый поставщик",
    date: "2026-11-24", minor: "1907", currency: "EUR", category: "other", basis: "Подписка по чеку",
  });
  await screen.getByRole("button", { name: "Отменить", exact: true }).click();
  await button("Обновить расходы на стенде").click();
  await label("Расход для документа").selectOption(first.id);
  const file = { name: "test.png", mimeType: "image/png", buffer: png };
  await label("Файл оригинала").setInputFiles(file);
  await button("Приложить оригинал").click();
  await shown("Оригинал приложен.");
  // Document blocks use kit buttons at their own width, not stretched across the card.
  for (const name of ["Приложить оригинал", "Найти документы"]) {
    const [buttonWidth, cardWidth] = await button(name).evaluate(node =>
      [node.getBoundingClientRect().width, node.closest(".ledger-record-card").getBoundingClientRect().width]);
    assert.ok(buttonWidth < cardWidth / 2, `${name}: ${buttonWidth} из ${cardWidth}`);
  }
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

  // Every screen state in both themes at 1440, 1280 and 390 px, without horizontal scrolling.
  const nb = "\u00a0";
  async function shot(name, target = page) {
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1440, 1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          `Горизонтальная прокрутка: ${name}, ${width}, ${colorScheme}`);
        if (process.env.UI_SCREENSHOTS) await target.screenshot({
          path: resolve(process.env.UI_SCREENSHOTS, `expenses-${name}-${colorScheme}-${width}.png`), ...target === page ? { fullPage: true } : {},
        });
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  const cellsOf = row => row.locator("td").evaluateAll(cells => cells.slice(0, 6).map(cell => cell.textContent));
  const projectTable = screen.getByRole("table", { name: "Расходы за ноябрь 2026" });
  const firstRow = projectTable.locator("tbody tr").filter({ hasText: "Подписка по чеку" }).first();
  // «К компенсации» marks the expense for the context's client in one step; no receipt is needed.
  await firstRow.getByRole("button", { name: "К компенсации", exact: true }).click();
  await shown("Трата отмечена к компенсации.");
  assert.deepEqual(await cellsOf(firstRow),
    ["24.11.2026", "Тестовый поставщикПодписка по чеку", `19,07${nb}€`, "не подтверждено", "✓Открыть", "К компенсацииКлиент К"]);
  // The invoice opens from its row with the same request as on the documents screen.
  await firstRow.getByRole("button", { name: /^Открыть инвойс / }).click();
  assert.ok([...archive.readOriginals(projectId)].some(item => item.id === opens.at(-1)));
  // All states side by side on «Все»: none, due, invoiced, settled by reconciliation, and one to settle by hand.
  await page.getByRole("tab", { name: "Все", exact: true }).click();
  const row = text => projectTable.locator("tbody tr").filter({ hasText: text }).first();
  const manualRow = row("Учебная связь");
  await manualRow.getByRole("button", { name: "Компенсировано", exact: true }).click();
  const settleForm = page.getByRole("form", { name: "Компенсировано: Учебная связь" });
  assert.equal(await settleForm.getByLabel("Дата возмещения", { exact: true }).inputValue(), "03.12.2026");
  // Small slice 19: the way is the owner's — nothing chosen at first, and the form does not go without it.
  const inInvoice = settleForm.getByRole("radio", { name: /^В составе счёта клиенту/ });
  const separate = settleForm.getByRole("radio", { name: /^Отдельным платежом/ });
  assert.deepEqual([await inInvoice.isChecked(), await separate.isChecked()], [false, false]);
  await shot("settle-form");
  await settleForm.getByRole("button", { name: "Отметить компенсированной" }).click();
  assert.equal(await inInvoice.evaluate(input => input.validity.valueMissing), true);
  assert.equal(await settleForm.isVisible(), true);
  assert.equal(await page.getByText("Трата отмечена компенсированной.", { exact: true }).count(), 0);
  // «В составе счёта»: the client's invoices; each says what it means for the tax.
  await inInvoice.check();
  const invoiceSelect = settleForm.getByLabel("Счёт клиенту", { exact: true });
  // The expense is of 12.11.2026: the October invoice is offered, not chosen for the owner (nothing paid that day, none from November on).
  assert.deepEqual([await invoiceSelect.locator("option").allTextContents(), await invoiceSelect.inputValue()],
    [["Выберите счёт", "№ 3 за 10.2026 · не оплачен"], ""]);
  assert.equal(await settleForm.getByRole("button", { name: "Отметить компенсированной" }).isDisabled(), true);
  await shot("settle-invoice");
  await separate.check();
  await settleForm.getByText(`Расход уменьшится в день возмещения на 39,90${nb}€.`, { exact: true }).waitFor();
  // The incoming operations within a week of the day: 20.11 for 21.11, none for 30.11.
  const receipts = settleForm.getByLabel("Входящая операция банка (необязательно)", { exact: true });
  await settleForm.getByLabel("Дата возмещения", { exact: true }).fill("2026-11-21");
  await settleForm.getByLabel("Дата возмещения", { exact: true }).blur();
  assert.deepEqual(await receipts.locator("option").allTextContents(), ["Без операции", `20.11.2026 · 240,00${nb}€ · Учебное поступление`]);
  await settleForm.getByLabel("Дата возмещения", { exact: true }).fill("2026-11-30");
  await settleForm.getByLabel("Дата возмещения", { exact: true }).blur();
  assert.deepEqual(await receipts.locator("option").allTextContents(), ["Без операции"]);
  await shot("settle-separate");
  await settleForm.getByRole("button", { name: "Отметить компенсированной" }).click();
  await shown("Трата отмечена компенсированной.");
  assert.deepEqual(await Promise.all(["Тестовый поставщик", "Учебная связь", "Учебная поездка", "Учебный хостинг", "Учебная канцелярия"]
    .map(async text => (await cellsOf(row(text))).slice(3))), [
    ["не подтверждено", "✓Открыть", "К компенсацииКлиент К"],
    ["не подтверждено", "нет", `Компенсировано 30.11.2026Клиент Котдельным платежом 30.11.2026 — расход уменьшен на 39,90 €отдельного поступления не видно: возможно, возмещение в составе счёта`],
    ["не подтверждено", "нет", "В счёте за ноябрь 2026Клиент К"],
    ["не подтверждено", "нет", "Компенсировано 20.11.2026Клиент К · оплата счёта по сверкев счёте № 3 за 10.2026 — расход вычитается, возмещение в доходе счёта"],
    ["не подтверждено", "нет", "Не нужна"],
  ]);
  const actionsOf = async text => row(text).locator("td").last().getByRole("button").allTextContents();
  assert.deepEqual(await Promise.all(["Тестовый поставщик", "Учебная связь", "Учебная поездка", "Учебный хостинг", "Учебная канцелярия"]
    .map(actionsOf)), [
    ["Компенсировано", "Вернуть", "Изменить"], ["Вернуть", "Изменить"], ["Компенсировано"], [], ["К компенсации", "Изменить"],
  ]);
  const summary = screen.getByRole("list", { name: "Итог компенсаций" });
  assert.deepEqual(await summary.locator("li").allTextContents(),
    [`К компенсации Клиент К: 469,07${nb}€ · Компенсировано в 2026: 279,90${nb}€`]);
  // A row without actions has no empty «Действия» caption on a narrow pane.
  await page.setViewportSize({ width: 390, height: 900 });
  assert.equal(await row("Учебный хостинг").locator('td[data-label="Действия"]').isVisible(), false);
  assert.equal(await row("Учебная поездка").locator('td[data-label="Действия"]').isVisible(), true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot("states");
  // «Вернуть» takes one step back.
  await manualRow.getByRole("button", { name: "Вернуть", exact: true }).click();
  await shown("Отметка возвращена.");
  assert.deepEqual((await cellsOf(manualRow)).slice(5), ["К компенсацииКлиент К"]);
  // A confirmed calculation holds «Учебная поездка»: it cannot be changed.
  assert.deepEqual(await marks.locked({ projectId: "second-test", expenseId: "billed" }), true);
  // The «К компенсации» filter: what still waits for the client's money, from any month.
  await screen.getByRole("button", { name: "К компенсации", exact: true }).first().click();
  const dueTable = screen.getByRole("table", { name: "Траты к компенсации" });
  assert.deepEqual(await dueTable.locator("tbody tr td:nth-child(2) strong").allTextContents(),
    ["Тестовый поставщик", "Учебная связь", "Учебная поездка", "Учебный курьер"]);
  // «Учебный курьер» is client М's: the form lists М and saving without touching the client keeps the mark.
  const courier = dueTable.locator("tbody tr").filter({ hasText: "Учебный курьер" }).first();
  await courier.getByRole("button", { name: "Изменить", exact: true }).click();
  const courierForm = page.getByRole("form", { name: "Изменить расход Учебный курьер" });
  assert.equal(await courierForm.getByLabel("Компенсирует клиент", { exact: true }).inputValue(), "client-m");
  assert.deepEqual(await courierForm.getByLabel("Компенсирует клиент", { exact: true }).locator("option").allTextContents(),
    ["Не компенсируется", "Клиент К", "Клиент М"]);
  await courierForm.getByLabel("Поставщик", { exact: true }).fill("Учебная доставка");
  await courierForm.getByRole("button", { name: "Сохранить изменения" }).click();
  await shown("Изменения сохранены.");
  const markOf = async id => (await call("expenses.compensationLedger", { year: 2026 })).rows.find(item => item.expense.id === id);
  assert.deepEqual([(await markOf("other-due")).expense.supplier, (await markOf("other-due")).compensation],
    ["Учебная доставка", { state: "due", clientId: "client-m" }]);
  await shot("filter");
  await screen.getByRole("button", { name: "К компенсации", exact: true }).first().click();
  // «Изменить» corrects the fields and moves the expense between a project and the general ledger.
  await manualRow.getByRole("button", { name: "Изменить", exact: true }).click();
  const editForm = page.getByRole("form", { name: "Изменить расход Учебная связь" });
  assert.equal(await editForm.getByLabel("Сумма расхода", { exact: true }).inputValue(), "39.90");
  await editForm.getByLabel("Где учитывать", { exact: true }).selectOption("_general");
  await editForm.getByLabel("База", { exact: true }).fill("39.90");
  await editForm.getByLabel("Ставка IVA", { exact: true }).selectOption("0");
  await shot("edit-form");
  await editForm.getByRole("button", { name: "Сохранить изменения" }).click();
  await shown("Изменения сохранены.");
  assert.deepEqual(await call("expense_list", { projectId: "second-test" }).then(rows => rows.map(item => item.id)), ["billed", "other-due", "other-paid", "paid", "plain"]);
  const [moved] = await call("expense_list", { projectId: "_general" });
  assert.deepEqual([moved.id, moved.vat], ["manual", { baseMinor: "3990", rate: "0", vatMinor: "0" }]);
  await page.getByRole("tab", { name: "Общие", exact: true }).click();
  assert.deepEqual((await cellsOf(row("Учебная связь"))).slice(5), ["К компенсацииКлиент К"]);
  // A reimbursed expense of client М: correcting its supplier passes, the mark and client stay.
  await page.getByRole("tab", { name: "Второй проект", exact: true }).click();
  await row("Учебный перевод").getByRole("button", { name: "Изменить", exact: true }).click();
  const transferForm = page.getByRole("form", { name: "Изменить расход Учебный перевод" });
  await transferForm.getByLabel("Поставщик", { exact: true }).fill("Учебный платёж");
  await transferForm.getByRole("button", { name: "Сохранить изменения" }).click();
  await shown("Изменения сохранены.");
  assert.deepEqual([(await markOf("other-paid")).expense.supplier, (await markOf("other-paid")).compensation],
    ["Учебный платёж", { state: "settled", clientId: "client-m", settledOn: "2026-11-20", automatic: false }]);
  await page.getByRole("tab", { name: "Autoname", exact: true }).click();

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
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "Общие", exact: true }).click();
  assert.equal(await page.getByRole("tab", { name: "Общие", exact: true }).getAttribute("aria-selected"), "true");
  const generalScreen = screen;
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
    assert.deepEqual((await call("expense_list", { projectId: "_general" })).map(item => item.id), ["manual"]);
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
        path: resolve(process.env.UI_SCREENSHOTS, `expenses-new-general-form-${colorScheme}-${width}.png`), fullPage: true,
      });
    }
  }
  await form.getByRole("button", { name: "Сохранить расход" }).click();
  await form.getByRole("status").filter({ hasText: "Расход сохранён." }).waitFor();
  const saved = (await call("expense_list", { projectId: "_general" })).find(item => item.basis === "Абонентская плата");
  assert.deepEqual(saved.vat, { baseMinor: "7005", rate: "10", vatMinor: "700" });
  assert.equal(saved.minor, "7705");
  assert.equal(saved.currency, "USD");
  assert.equal(await field("База").inputValue(), "");
  const generalRow = generalScreen.locator("tbody tr").filter({ hasText: "Абонентская плата" });
  // A new expense takes the context's client by default: it is «к компенсации» right away.
  assert.deepEqual(await cellsOf(generalRow),
    ["30.11.2026", "Тестовый поставщикАбонентская плата", `77,05${nb}$IVA 10 %: 7,00${nb}$ с базы 70,05${nb}$`, "не подтверждено", "нет", "К компенсацииКлиент К"]);
  assert.equal(await generalScreen.getByRole("button", { name: "Сверить чек" }).count(), 0);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Горизонтальная прокрутка списка общих расходов при ширине ${width} и теме ${colorScheme}`);
      if (process.env.UI_SCREENSHOTS) await generalRow.screenshot({
        path: resolve(process.env.UI_SCREENSHOTS, `expenses-general-row-${colorScheme}-${width}.png`),
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "Autoname", exact: true }).click();
  const projectRow = projectTable.locator("tbody tr").filter({ hasText: "Подписка по чеку" }).first();
  assert.deepEqual(await cellsOf(projectRow),
    ["24.11.2026", "Тестовый поставщикПодписка по чеку", `19,07${nb}€`, "не подтверждено", "✓Открыть", "К компенсацииКлиент К"]);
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
    assert.deepEqual((await call("expense_list", { projectId })).map(item => item.currency), ["EUR"]);
  }
  await projectCurrency.clear();
  await projectCurrency.pressSequentially("USD");
  assert.equal(await projectAmount.inputValue(), "19.07");
  await button("Сохранить расход").click();
  await shown("Расход сохранён.");
  assert.deepEqual((await call("expense_list", { projectId })).map(item => item.currency).sort(), ["EUR", "USD"]);
  assert.deepEqual(errors, []);
  console.log("PASS Chromium: отметки трат и компенсация без чека (к компенсации, компенсировано, вернуть, фильтр, перенос в общие), обязательная причина расхождения, расход, ручной оригинал, поиск Mail/Telegram и отказ доступа, повтор CSV, конфликт, частичная оплата с комиссией, общие расходы и редактируемый IVA, способ возмещения («в составе счёта» или «отдельным платежом», без выбора по умолчанию), ширины 1440/1280/390 в светлой и тёмной темах.");
} finally {
  await browser.close();
  db.close();
  await host.harness.lifecycle.dispose();
}
