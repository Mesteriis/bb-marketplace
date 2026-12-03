import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

import { openLedger } from "../native-workspace/stand.mjs";

test("вход BB: финансы, повтор CSV, отдельное восстановление и навигация", { timeout: 65_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-entry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const targetId = "00000000-0000-4000-8000-000000000022";
  const gitDir = join(directory, "backups.git");
  const destination = join(directory, "private.git");
  for (const path of [gitDir, destination]) {
    execFileSync("git", ["init", "--quiet", "--bare", path]);
    await chmod(path, 0o700);
  }
  const settings = { LEDGER_BACKUP_KEY: randomBytes(32).toString("hex"), LEDGER_BACKUP_GIT_DIR: gitDir,
    LEDGER_BACKUP_PRIVATE_GIT_DIR: destination, LEDGER_RESTORE_PROFILE: targetId };
  const oldSettings = Object.fromEntries(Object.keys(settings).map(name => [name, process.env[name]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [name, value] of Object.entries(oldSettings)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const configuration = join(directory, "ledger.json");
  await writeFile(configuration, JSON.stringify({
    archive: "synthetic-archive", contractId: "itq", jira: [], projectIds: ["synthetic-project"], billingProjectId: "synthetic-project",
    policies: [{ startsOn: "2026-11-01", policy: { contractId: "itq", versionId: "v1", source: "Договор стенда",
      eurSurcharge: "0", surchargeSource: "Договор стенда", issuanceChannel: "Стенд" } }],
    tax: [
      { taxpayerId: "synthetic-business", rule: "vat-general", from: "2026-07-01", through: "2026-09-30", verifiedOn: "2026-09-25",
        snapshot: { source: "Учёт стенда", gaps: [], data: { entries: [{ side: "output", recognizedOn: "2026-09-20", vatMinor: "21000" }] } } },
      { taxpayerId: "annual-taxpayer", rule: "vat-annual", from: "2027-01-01", through: "2027-12-31", component: "advance", verifiedOn: "2027-01-01",
        snapshot: { source: "Учёт стенда", gaps: [], data: { previousTurnoverMinor: "8500000", reference: { kind: "previous-filings", balanceMinor: "40000" } } } },
    ],
  }), { mode: 0o600 });
  const { bb, rpc, post, unlock } = await setup(t, directory, configuration);
  const token = await unlock();
  const add = input => rpc("registry.add", { token, ...input });
  await add({ kind: "business", id: "synthetic-business", name: "Synthetic company" });
  // The client's own business keeps synthetic-business a taxpayer outside settlements, read with no client chosen.
  await add({ kind: "business", id: "stand-business", name: "Stand company" });
  // Reporting is chosen by business: the annual VAT taxpayer is one too.
  await add({ kind: "business", id: "annual-taxpayer", name: "Annual company" });
  await add({ kind: "client", id: "saved-client", businessId: "stand-business", name: "Клиент из копии" });
  await add({ kind: "project", id: "synthetic-project", clientId: "saved-client", name: "Проект стенда",
    jiraInstance: "synthetic-jira", jiraProjectKey: "TEST" });
  await add({ kind: "contract", id: "itq", clientId: "saved-client", reference: "ITQ", importedArchive: "synthetic-archive",
    conversion: { kind: "cbr_surcharge", surcharge: "0", source: "Договор стенда" } });
  await add({ kind: "contractVersion", id: "v1", contractId: "itq", version: 1, startsOn: "2026-11-01", source: "Договор стенда" });
  // Since 28d419c5 the month is calculated for the chosen contract with its settlement, not for a configured one.
  await rpc("registry.setSettlement", { token, clientId: "saved-client", contractId: "itq", contour: "autonomo",
    currency: "EUR", accountId: "synthetic-bank" });
  await add({ kind: "rate", id: "synthetic-rate", contractId: "itq", projectId: "synthetic-project", startsOn: "2026-11-01",
    endsBefore: null, currency: "RUB", unit: "hour", minor: "100000", source: "Договор стенда" });
  const storage = bb.storage.database();
  storage.prepare("INSERT INTO imported_worklogs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "synthetic-jira", "101", "synthetic", 0, 0, null, "TEST-1", null, "2026-11-20", 3600, null);
  const pdf = Buffer.from("%PDF-1.7\nSynthetic archived PDF\n%%EOF");
  const document = Buffer.from("{}");
  const sha256 = value => createHash("sha256").update(value).digest("hex");
  storage.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "synthetic-archive", 2026, 5, "2026-10", "EUR", "717500", document, sha256(document), pdf, sha256(pdf));
  await rpc("taxPlanning.saveProfile", { token, id: "draft", taxpayerId: "synthetic-business",
    startsOn: "2026-01-01", endsBefore: null, regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
    verification: null });
  await assert.rejects(rpc("backup.readRestored", { token, targetId }), { code: "not_found" });

  const { page, errors } = await openLedger(t, { post, rpc });
  const button = name => page.getByRole("button", { name, exact: true });
  const text = name => page.getByText(name, { exact: true });
  const restored = name => page.getByRole("region", { name: "Восстановленный профиль" }).getByText(name, { exact: true });
  const monthNames = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
  const goToMonth = async id => {
    const months = page.getByRole("group", { name: "Расчётный месяц" });
    const target = Number(id.slice(0, 4)) * 12 + Number(id.slice(5, 7)) - 1;
    const shown = async () => {
      const [name, year] = (await months.locator("output").textContent()).split(" ");
      return Number(year) * 12 + monthNames.indexOf(name);
    };
    for (let step = 0; step < 60 && await shown() !== target; step++) {
      await months.getByRole("button", { name: await shown() > target ? "Предыдущий месяц" : "Следующий месяц" }).click();
    }
    assert.equal(await shown(), target);
  };

  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await button("Войти").click();
  await button("Резервные копии").click();
  await button("Создать зашифрованную копию").click();
  await text("Зашифрованная копия сохранена локально.").waitFor();
  await button("Синхронизировать с Git").click();
  await page.getByText("Снимок синхронизирован", { exact: false }).waitFor();
  // A client added after the copy, through the screen, so the context bar learns of it like the owner would.
  await button("Клиенты").click();
  await button("Новый клиент").click();
  const newClient = page.locator("form").filter({ has: button("Сохранить клиента") });
  await newClient.getByRole("combobox", { name: "Предприниматель" }).selectOption("synthetic-business");
  await newClient.getByLabel("Название", { exact: true }).fill("Клиент рабочего профиля");
  await button("Сохранить клиента").click();
  await page.locator("select").locator('option[value="klient-rabochego-profilya"]').first().waitFor({ state: "attached" });
  await button("Резервные копии").click();
  await button("Проверить копию").click();
  await text("Проверка пройдена.").waitFor();
  await button("Подготовить восстановление").click();
  await page.getByRole("checkbox", { name: "Подтверждаю восстановление в отдельный пустой профиль" }).check();
  await button("Восстановить в отдельный профиль").click();
  await button("Открыть восстановленную копию").click();
  await restored("Клиент из копии").waitFor();
  assert.equal(await restored("Клиент рабочего профиля").count(), 0);
  await button("Вернуться в рабочий профиль").click();
  await button("Открыть ранее восстановленный профиль").click();
  await restored("Клиент из копии").waitFor();
  await button("Вернуться в рабочий профиль").click();
  await button("Клиенты").click();
  await page.locator("select").filter({ has: page.locator('option[value="klient-rabochego-profilya"]') }).selectOption("klient-rabochego-profilya");
  await page.getByRole("heading", { name: "Клиент рабочего профиля" }).waitFor();
  assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
  const optionSelect = value => page.locator("select").filter({ has: page.locator(`option[value="${value}"]`) });
  await optionSelect("saved-client").selectOption("saved-client");
  await button("Договоры").click();
  await page.getByRole("region", { name: "Договор ITQ" }).waitFor();
  await text("Проверить ставку на дату").click();
  await page.getByLabel("Проект для проверки ставки").selectOption("synthetic-project");
  await page.getByLabel("Дата проверки ставки").fill("2026-11-20");
  await button("Найти ставку").click();
  await page.getByText(/^Проект стенда · 20\.11\.2026 · /).waitFor();
  await button("История").click();
  await page.getByRole("region", { name: "Лента событий" }).getByText("Ставка · Проект стенда", { exact: true }).first().waitFor();

  await button("Обзор").click();
  await goToMonth("2026-11");
  // The overview: the month's hours and figures, no expenses yet.
  const totals = page.getByRole("region", { name: /^Итоги месяца/ });
  await page.getByRole("region", { name: "Часы месяца" }).getByText("1 ч", { exact: true }).first().waitFor();
  assert.equal(await totals.locator(".ledger-metric").nth(1).locator("dd").first().textContent(), "0,00\u00a0€");
  assert.equal(await rpc("billing.latest", { token, contractId: "itq", month: "2026-11" }), null);

  const expense = { token, projectId: "synthetic-project", expenseId: "pending-receipt" };
  await rpc("expense_save", { token, projectId: expense.projectId, id: expense.expenseId, supplier: "Учебный поставщик",
    category: "other", date: "2026-11-12", minor: "500", currency: "EUR", basis: "Учебный чек" });
  const { id: receiptId } = await rpc("expense_original_upload", { ...expense, kind: "receipt", name: "test.pdf",
    source: { kind: "manual" }, content: pdf.toString("base64") });

  await button("Закрытие месяца").click();
  await goToMonth("2026-09");
  // September is before the contract version of 01.11.2026: the refusal names it.
  await page.getByText("Условия договора не подтверждены.", { exact: true }).waitFor();
  assert.equal(await button("Подтвердить ручной курс").count(), 0);
  await goToMonth("2026-11");
  async function confirmRate() {
    await page.getByLabel("Последний рабочий день").fill("30.11.2026");
    await page.getByLabel("Источник календаря").fill("Календарь стенда");
    await page.getByLabel("Источник котировок").fill("Источник стенда");
    await page.getByLabel("Причина ручного подтверждения").fill("Синтетическое подтверждение");
    await page.getByLabel("Курс EUR в RUB").fill("100");
    await page.getByLabel("Курс USD в RUB").fill("90");
    await button("Подтвердить ручной курс").click();
    await text("Курс подтверждён.").waitFor();
    await page.getByRole("checkbox", { name: "Подтверждаю сумму расчёта" }).check();
  }
  await confirmRate();
  // An unconfirmed receipt no longer holds the close: expenses «к компенсации» are picked in the close itself.
  assert.equal(await button("Подтвердить сумму").isDisabled(), false);
  assert.equal(await text("Завершите открытые проверки месяца.").count(), 0);
  await rpc("expenses.confirmCompensation", { ...expense, receiptId, minor: "500", currency: "EUR" });
  await button("Обзор").click();
  // The receipt's expense is an expense of the month in the contract's currency.
  await page.getByRole("region", { name: /^Итоги месяца/ }).getByText("5,00\u00a0€", { exact: true }).waitFor();
  await button("Закрытие месяца").click();
  await confirmRate();
  await button("Подтвердить сумму").click();
  await page.getByText("Месяц закрыт", { exact: false }).waitFor();
  const closed = await rpc("billing.latest", { token, contractId: "itq", month: "2026-11" });
  assert.equal(closed.calculation.fx.date, "2026-11-30");
  assert.equal(closed.calculation.fx.source, "Источник стенда");

  async function download(control) {
    const pending = page.waitForEvent("download", { timeout: 20_000 });
    await (typeof control === "string" ? button(control) : control).click();
    return readFile(await (await pending).path());
  }
  // «Счета» of the year: the closed November is a draft row, the October archive invoice a MacTower row.
  await button("Счета").click();
  const yearTable = page.getByRole("region", { name: "Счета за год" });
  assert.equal((await download(yearTable.getByRole("button", { name: /^Открыть: Ноябрь 2026, Ledger/ }))).subarray(0, 4).toString(), "%PDF");
  assert.deepEqual(await download(yearTable.getByRole("button", { name: /^Открыть: Октябрь 2026, MacTower/ })), pdf);

  // Tax archive, tax planning and old accounts belong to no settlement: the rest of the walk has no client chosen.
  await optionSelect("saved-client").selectOption("");
  await button("Архив AEAT").click();
  // Reporting belongs to a business: the bar asks for the taxpayer, here the one without settlements.
  const taxpayer = page.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Предприниматель", exact: true });
  await taxpayer.selectOption("synthetic-business");
  await text("За 2026 год в архиве AEAT нет периодов этого предпринимателя.").waitFor();
  await button("Новый период").click();
  assert.equal(await page.getByLabel("Налогоплательщик").inputValue(), "synthetic-business");
  await page.getByLabel("Год", { exact: true }).fill("2026");
  await page.getByLabel("Код периода").fill("4T");
  await button("Создать период AEAT").click();
  await page.getByRole("heading", { name: "Архив AEAT · 2026 / 4T" }).waitFor();

  const archive = data => rpc("taxArchive.add", { token, ...data });
  for (const [prefix, taxpayerId, year, code, model, date] of [
    ["q3", "synthetic-business", 2026, "3T", "303", "2026-10-12"],
    ["annual", "annual-taxpayer", 2027, "0A", "999", "2027-04-20"],
  ]) {
    const periodId = prefix + "-period";
    const documentId = prefix + "-doc";
    const declarationId = prefix + "-form";
    await archive({ kind: "period", id: periodId, taxpayerId, year, code });
    await archive({ kind: "document", id: documentId, periodId, name: "receipt.pdf", contentType: "application/pdf",
      issuedOn: date, contentBase64: pdf.toString("base64") });
    await archive({ kind: "declaration", id: declarationId, periodId, documentId, model, formVersion: "Стенд", filingYear: year,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
    await archive({ kind: "payment", id: prefix + "-payment", periodId, declarationId, documentId, paidOn: date,
      minor: "9000", reference: prefix + "-receipt" });
  }
  await archive({ kind: "package", id: "q3-package", periodId: "q3-period", declarationId: "q3-form",
    name: "q3.zip", contentType: "application/zip", exportedAt: "2026-10-12T10:00:00Z", contentBase64: pdf.toString("base64") });
  await button("Обзор").click();
  await button("Архив AEAT").click();
  await optionSelect("q3-period").selectOption("q3-period");
  const payload = JSON.parse((await download("Скачать данные подачи")).toString());
  assert.equal(payload.period.id, "q3-period");
  assert.equal(payload.package.id, "q3-package");
  assert.deepEqual(Buffer.from(payload.contentBase64, "base64"), pdf);

  await button("Налоговое планирование").click();
  await taxpayer.selectOption("stand-business");
  await text(/^За 2026 год у предпринимателя нет подтверждённых налоговых периодов\./).waitFor();
  await taxpayer.selectOption("synthetic-business");
  await page.locator("summary", { hasText: "Подтверждение gestoría" }).click();
  await page.getByLabel("Профиль для подтверждения").selectOption("draft");
  await page.getByLabel("Дата подтверждения").fill("2026-11-01");
  await page.getByLabel("Gestoría", { exact: true }).fill("Gestoría стенда");
  await page.getByLabel("Основание подтверждения").fill("036 стенда");
  await button("Сохранить подтверждение").click();
  await page.getByLabel("Подтверждённый профиль").selectOption("draft");
  await page.locator("summary", { hasText: "Новый сценарий доходов и расходов" }).click();
  await page.getByLabel("Описание сценария").fill("Сценарий стенда");
  await page.getByLabel("Изменение расходов, €").fill("100");
  await button("Сохранить сценарий").click();
  await text("Сценарий сохранён.").waitFor();
  await page.getByLabel("Период", { exact: true }).selectOption("2026-09-30");
  await button("Рассчитать").click();
  await page.getByRole("heading", { name: "Предпросмотр прогноза" }).waitFor();
  await button("Сохранить версию").click();
  await page.getByRole("heading", { name: /^Версия прогноза/ }).first().waitFor();
  const saved = await rpc("taxPlanning.forecasts", { token, taxpayerId: "synthetic-business" });
  assert.equal(saved.items.length, 1);
  const notices = await rpc("taxPlanning.notifications", { token, taxpayerId: "synthetic-business" });
  assert.ok(notices.length);
  const noticeButtons = page.getByRole("button", { name: "Отметить напоминание", exact: true });
  assert.equal(await noticeButtons.count(), notices.length);
  await noticeButtons.first().click();
  await text("Напоминание отмечено.").waitFor();
  assert.equal(await noticeButtons.count(), notices.length - 1);

  await button("Банковская сверка").click();
  await page.getByLabel("Идентификатор счёта").fill("synthetic-account");
  await button("Выбрать счёт").click();
  await page.getByText("Несверенных операций по счёту нет.", { exact: true }).waitFor();
  await button("Загрузить выписку").click();
  const csv = { name: "stand.csv", mimeType: "text/csv", buffer: Buffer.from(
    "id,date,amount,currency,description\nstand-01,2026-10-12,59.50,EUR,Synthetic statement\nstand-tax,2026-10-12,-90.00,EUR,Synthetic tax charge\n") };
  await page.getByLabel("Выписка CSV").setInputFiles(csv);
  await button("Просмотреть выписку").click();
  await text("Новые: 2 · Повторы: 0").waitFor();
  await button("Импортировать выписку").click();
  await text("Выписка импортирована.").waitFor();
  await button("Просмотреть выписку").click();
  await text("Новые: 0 · Повторы: 2").waitFor();
  assert.equal(await button("Импортировать выписку").isDisabled(), true);

  await button("Налоговое планирование").click();
  await page.getByRole("button", { name: /^30\.09\.2026 · / }).last().click();
  await button("Сверить оплату").click();
  await page.getByRole("heading", { name: "Списания для оплаты q3-receipt" }).waitFor();
  await optionSelect("synthetic-account").selectOption("synthetic-account");
  await button("Найти списание").click();
  await optionSelect("stand-tax").selectOption("stand-tax");
  await page.getByLabel("Причина сверки оплаты").fill("Сверено по выписке стенда");
  await button("Подтвердить списание").click();
  await page.getByText("Списание подтверждено · Сверено по выписке стенда").waitFor();
  await text("Завершить действие профиля").click();
  await optionSelect("draft").last().selectOption("draft");
  await page.getByLabel("Действует до (исключая)").fill("2027-01-01");
  await page.getByLabel("Причина завершения").fill("Закрытие профиля стенда");
  await button("Завершить профиль").click();
  assert.equal((await rpc("taxPlanning.profiles", { token, taxpayerId: "synthetic-business" }))[0].endsBefore, "2027-01-01");

  await rpc("taxPlanning.saveProfile", { token, id: "annual-profile", taxpayerId: "annual-taxpayer",
    startsOn: "2027-01-01", endsBefore: null, regime: { territory: "common", rule: "vat-annual" },
    verification: { checkedOn: "2027-01-01", gestor: "Стенд", reference: "Стенд" } });
  await rpc("taxPlanning.saveForecast", { token, id: "annual-advance", taxpayerId: "annual-taxpayer",
    profileId: "annual-profile", on: "2027-04-03", component: "advance" });
  await taxpayer.selectOption("annual-taxpayer");
  const reportingYear = page.getByRole("region", { name: "Контекст расчётов" }).getByRole("group", { name: "Год отчётности" });
  await reportingYear.getByRole("button", { name: "Следующий год" }).click();
  await page.getByRole("button", { name: /^31\.12\.2027 · / }).last().click();
  await button("Найти оплаты в архиве AEAT").click();
  await optionSelect("annual-payment").selectOption("annual-payment");
  await page.getByLabel("Основание привязки").fill("Квитанция подтверждает аванс стенда");
  await button("Привязать годовую оплату").click();
  await text("Квитанция подтверждает аванс стенда").waitFor();
  await reportingYear.getByRole("button", { name: "Предыдущий год" }).click();

  // The quarter belongs to the taxpayer; its only autónomo project in euros is the package's project.
  await button("Квартальный пакет").click();
  await taxpayer.selectOption("stand-business");
  await text("Ожидается").waitFor();
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  await button("Счета").click();
  // Invoices follow the client, which the reporting sections did not need.
  await optionSelect("saved-client").first().selectOption("saved-client");
  await goToMonth("2026-11");
  await button("Выставить счёт").click({ timeout: 5000 });
  await page.getByLabel("Номер счёта").fill("6");
  await page.getByLabel("Дата выставления").fill("01.12.2026");
  await page.getByLabel("Подтверждение выпуска").fill("Синтетический выпуск");
  const original = page.getByLabel("Оригинал счёта PDF");
  await original.setInputFiles({ name: "bad.pdf", mimeType: "application/pdf", buffer: Buffer.from("Not a PDF") });
  await button("Сохранить выставленный счёт").click();
  await text("Данные не прошли проверку.").waitFor();
  assert.equal(await button("Открыть выпущенный оригинал").count(), 0);
  await original.setInputFiles({ name: "issued.pdf", mimeType: "application/pdf", buffer: pdf });
  await button("Сохранить выставленный счёт").click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await yearTable.getByRole("cell", { name: "Выставлен", exact: true }).waitFor();
  await yearTable.getByRole("button", { name: "Все документы" }).click();
  await page.getByText(/Выставленный счёт № .*редакция/).press("Enter");
  const disclosure = page.locator(".ledger-disclosure[open] .ledger-disclosure-body");
  assert.equal(await disclosure.evaluate(node => getComputedStyle(node).animationName), "none");
  assert.deepEqual(await download("Открыть выпущенный оригинал"), pdf);
  // The day typed as 01.12.2026 reached the server as an ISO day.
  const issuedDocument = JSON.parse(String(storage.prepare(
    "SELECT body FROM ledger_billing_documents WHERE json_extract(body, '$.kind')='issued'").get().body));
  assert.equal(issuedDocument.issuedOn, "2026-12-01");
  await button("Квартальный пакет").click();
  await text("Выставлен").waitFor();
  await button("Собрать пакет").click();
  await button("Подтвердить выпуск").click();
  assert.equal((await download("Скачать ZIP")).subarray(0, 2).toString(), "PK");

  // Verify keyboard entry and every route at the two shell breakpoints.
  const sections = ["Обзор", "История", "Клиенты", "Время и встречи", "Закрытие месяца",
    "Договоры", "Счета", "Расходы и компенсации", "Банковская сверка", "Налоговое планирование",
    "Квартальный пакет", "Архив AEAT", "Резервные копии"];
  const nav = page.getByRole("navigation", { name: "Разделы Ledger" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const section of sections) {
      if (width === 390) await button("Панель разделов BB").press("Enter");
      await nav.getByRole("button", { name: section, exact: true }).press("Enter");
      await page.getByRole("heading", { name: section, level: 1, exact: true }).waitFor();
      assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, section);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const scoped = { token, clientId: "saved-client", contractId: "itq" };
  await optionSelect("saved-client").first().selectOption("");
  await button("Банковская сверка").click();
  await page.getByText(/Счёт с операциями без подтверждённой привязки нельзя назначить/).waitFor();
  await assert.rejects(rpc("registry.setSettlement", { ...scoped, contour: "autonomo",
    currency: "EUR", accountId: "synthetic-account" }), { code: "conflict" });
  await rpc("registry.setSettlement", { ...scoped, contour: "autonomo", currency: "EUR", accountId: "scoped-account" });
  const scopedCsv = "id,date,amount,currency,description\nstand-interest,2026-10-12,1.23,EUR,Bank interest\nscoped-unknown,2026-10-13,5.00,EUR,Unrecognized receipt";
  const statement = { ...scoped, account: "scoped-account", csv: scopedCsv };
  const confirmation = (await rpc("bank.previewImport", statement)).token;
  await rpc("bank.applyImport", { ...statement, confirmation });
  await button("Клиенты").click();
  await optionSelect("saved-client").selectOption("saved-client");
  await button("Банковская сверка").click();
  const bankScreen = page.getByRole("region", { name: "Банковская сверка" });
  await bankScreen.getByText("scoped-account", { exact: true }).waitFor();
  const operationsTable = bankScreen.getByRole("table", { name: "Операции к сверке" });
  await operationsTable.locator("tbody tr").filter({ hasText: "Bank interest" }).getByRole("button", { name: /^Сопоставить/ }).click();
  await page.getByLabel("Причина учёта без счёта").fill("Банковские проценты");
  await button("Учесть без выставленного счёта").click();
  await text("Поступление учтено без выставленного счёта.").waitFor();
  assert.equal(await operationsTable.getByText("Bank interest").count(), 0);
  assert.equal(await operationsTable.getByText("Unrecognized receipt").count(), 1);
  assert.equal(await operationsTable.getByText("Synthetic statement").count(), 0);
  const recorded = JSON.parse(storage.prepare("SELECT receipt FROM ledger_bank_non_invoice").get().receipt);
  assert.equal(recorded.reason, "Банковские проценты");
  assert.equal(recorded.author, "ledger-owner");
  assert.deepEqual(recorded.selection, { clientId: "saved-client", contractId: "itq" });

  const issued = { archive: "synthetic-archive", year: 2026, number: 6 };
  assert.equal(storage.prepare("SELECT number FROM imported_invoices WHERE number=6").get(), undefined);
  const gross = BigInt(closed.calculation.totalEurMinor);
  const amount = `${gross / 100n}.${String(gross % 100n).padStart(2, "0")}`;
  const issuedPayment = { ...scoped, account: "scoped-account",
    csv: `id,date,amount,currency,description\nissued-six,2026-12-05,${amount},EUR,Ledger invoice 6` };
  const proposal = await rpc("bank.previewImport", issuedPayment);
  await rpc("bank.applyImport", { ...issuedPayment, confirmation: proposal.token });
  await button("Обновить операции").click();
  await operationsTable.locator("tbody tr").filter({ hasText: "Ledger invoice 6" }).getByRole("button", { name: /^Сопоставить/ }).click();
  await page.getByLabel("Счёт к оплате").selectOption(JSON.stringify(issued));
  await button("Просмотреть связь").click();
  await button("Подтвердить связь").click();
  await text("Операция сверена.").waitFor();
  assert.equal((await rpc("bank.balance", { ...scoped, ...issued })).remainingMinor, "0");
  assert.equal(storage.prepare("SELECT number FROM ledger_bank_payments WHERE id='issued-six'").get()?.number, 6);

  assert.deepEqual(errors, []);
});
