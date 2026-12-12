// «Расходы и компенсации», «Банковская сверка», «Налоговое планирование», «Квартальный пакет», «Архив AEAT»,
// «Резервные копии» and the plugin settings against the real server, on the native-workspace stand (variables:
// tests/native-workspace/README.md). Columns, money per currency, the RPCs behind each screen (the stand's request
// journal), reporting by business whatever client is chosen, and every form, dialog and disclosure open at 1440, 1163
// and 390 px in both themes. LEDGER_MONEY_SHOTS saves the screenshots; LEDGER_MONEY_JOURNAL prints the journal.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { openLedger, settingsPath, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_MONEY_SHOTS;
const nb = " ";
const pdf = Buffer.from("%PDF-1.4\n% synthetic\n").toString("base64");

async function environment(t) {
  const directory = await mkdtemp(join(tmpdir(), "ledger-money-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const gitDir = join(directory, "backups.git");
  const destination = join(directory, "private.git");
  for (const path of [gitDir, destination]) {
    execFileSync("git", ["init", "--quiet", "--bare", path]);
    await chmod(path, 0o700);
  }
  const settings = { LEDGER_BACKUP_KEY: randomBytes(32).toString("hex"), LEDGER_BACKUP_GIT_DIR: gitDir,
    LEDGER_BACKUP_PRIVATE_GIT_DIR: destination, LEDGER_RESTORE_PROFILE: "00000000-0000-4000-8000-000000000033" };
  // The backup settings go to the stand's own environment (tests/support/plugin-env.ts), restored after the test.
  const configuration = join(directory, "ledger.json");
  await writeFile(configuration, JSON.stringify({
    archive: "money-archive", contractId: "deal", jira: [], projectIds: ["alpha"], billingProjectId: "alpha",
    policies: [{ startsOn: "2026-01-01", policy: { contractId: "deal", versionId: "deal-v1", source: "Договор стенда",
      eurSurcharge: "0", surchargeSource: "Договор стенда", issuanceChannel: "Стенд" } }],
    tax: [{ taxpayerId: "biz", rule: "vat-general", from: "2026-07-01", through: "2026-09-30", verifiedOn: "2026-09-25",
      snapshot: { source: "Учёт стенда", gaps: [], data: { entries: [{ side: "output", recognizedOn: "2026-09-20", vatMinor: "21000" }] } } }],
  }), { mode: 0o600 });
  return { directory, configuration, settings };
}

async function seed(rpc, token) {
  const add = row => rpc("registry.add", { token, ...row });
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "business", id: "second", name: "Вторая компания" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки" },
    { kind: "client", id: "other", businessId: "second", name: "Второй клиент" },
    { kind: "project", id: "alpha", clientId: "client", name: "Проект Альфа" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки", importedArchive: "money-archive",
      conversion: { kind: "cbr_surcharge", surcharge: "0", source: "Договор стенда" } },
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-01-01", source: "Договор стенда" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "alpha", minor: "100000", currency: "RUB", unit: "hour",
      source: "Договор стенда", startsOn: "2026-01-01", endsBefore: null },
  ]) await add(row);
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bank-main" });
  // November: two expenses in euros (one with IVA and a receipt waiting for its compensation) and one in roubles.
  for (const expense of [
    { id: "soft", supplier: "Учебный поставщик", category: "ai_subscription", date: "2026-11-05", minor: "12100", currency: "EUR",
      basis: "Учебная подписка", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } },
    { id: "hotel", supplier: "Учебная гостиница", category: "other", date: "2026-11-10", minor: "500000", currency: "RUB", basis: "Учебная поездка" },
    { id: "cable", supplier: "Учебный магазин", category: "equipment", date: "2026-11-12", minor: "5000", currency: "EUR", basis: "Учебный кабель" },
  ]) await rpc("expense_save", { token, projectId: "alpha", ...expense });
  await rpc("expense_original_upload", { token, projectId: "alpha", expenseId: "cable", kind: "receipt", name: "cable.pdf",
    source: { kind: "manual" }, content: pdf });
  await rpc("expense_save", { token, projectId: "_general", id: "office", supplier: "Учебный коворкинг", category: "other",
    date: "2026-11-03", minor: "30000", currency: "EUR", basis: "Учебная аренда" });
  // The settlement account's statement.
  const statement = { token, clientId: "client", contractId: "deal", account: "bank-main",
    csv: "id,date,amount,currency,description\nop-in,2026-11-15,59.50,EUR,Учебное поступление\nop-fee,2026-11-16,-3.00,EUR,Учебная комиссия\n" };
  const preview = await rpc("bank.previewImport", statement);
  await rpc("bank.applyImport", { ...statement, confirmation: preview.token });
  // Reporting: a confirmed profile, a saved forecast and an AEAT period with its records.
  await rpc("taxPlanning.saveProfile", { token, id: "profile", taxpayerId: "biz", startsOn: "2026-01-01", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
    verification: { checkedOn: "2026-01-02", gestor: "Gestoría стенда", reference: "036 стенда" } });
  await rpc("taxPlanning.saveForecast", { token, id: "forecast", taxpayerId: "biz", profileId: "profile", on: "2026-09-30" });
  const archive = data => rpc("taxArchive.add", { token, ...data });
  await archive({ kind: "period", id: "q3", taxpayerId: "biz", year: 2026, code: "3T" });
  await archive({ kind: "document", id: "q3-doc", periodId: "q3", name: "receipt.pdf", contentType: "application/pdf",
    issuedOn: "2026-10-12", contentBase64: pdf });
  await archive({ kind: "declaration", id: "q3-form", periodId: "q3", documentId: "q3-doc", model: "303", formVersion: "Стенд",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await archive({ kind: "payment", id: "q3-payment", periodId: "q3", declarationId: "q3-form", documentId: "q3-doc",
    paidOn: "2026-10-12", minor: "21000", reference: "q3-receipt" });
}

test("деньги и отчётность: таблицы, валюты, запросы, отчётность по предпринимателю и формы на трёх ширинах", { timeout: 400_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  const { directory, configuration, settings } = await environment(t);
  const { post, rpc, unlock } = await setup(t, directory, configuration, undefined, settings);
  const token = await unlock();
  await seed(rpc, token);
  await rpc("backup.save", { token });
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z" }, workspacePath + "/month");
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  const client = bar.getByRole("combobox", { name: "Клиент", exact: true });
  const taxpayer = bar.getByRole("combobox", { name: "Предприниматель", exact: true });
  await sectionShown(page, "Месяц договора");
  const open = async section => {
    if (!(await nav.isVisible())) await page.getByRole("button", { name: "Панель разделов BB" }).click();
    await openSection(page, section);
    await sectionShown(page, section);
  };
  const button = (name, scope = body) => scope.getByRole("button", { name, exact: true });
  const byCall = (a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b));
  const since = () => { const start = calls.log.length; return () => calls.log.slice(start); };
  const settle = () => page.waitForTimeout(400);
  const show = (label, entries) => { if (process.env.LEDGER_MONEY_JOURNAL) console.log(label, JSON.stringify(entries)); };
  // With a modal dialog open the page behind it is inert: the dialog's own primary counts.
  const primaries = async () => {
    const dialog = page.locator("dialog[open]");
    // One primary action on the screen; «Новый счёт» of the top bar belongs to the shell.
    return (await dialog.count() ? dialog : body.locator("main")).locator('[data-rank="primary"]').filter({ visible: true }).allTextContents();
  };
  const cells = (table, count) => table.locator("tbody tr:not(.ledger-table-detail):not(.ledger-table-group)").evaluateAll((rows, count) =>
    rows.map(row => [...row.cells].slice(0, count).map(cell => cell.textContent)), count);

  // Расходы: the month's table with the spent, invoice and compensation marks; totals per currency, never summed.
  await client.selectOption("client");
  let journal = since();
  await open("Расходы и компенсации");
  const expenses = body.getByRole("table", { name: "Расходы за ноябрь 2026" });
  await expenses.getByText("Учебная гостиница", { exact: true }).waitFor();
  await settle();
  show("expenses", journal());
  assert.deepEqual(await expenses.locator("thead th").allTextContents(),
    ["Дата", "Поставщик", "Сумма", "Потрачено", "Инвойс", "Компенсация", "Действия"]);
  assert.deepEqual(await cells(expenses, 7), [
    ["12.11.2026", "Учебный магазинУчебный кабель", `50,00${nb}€`, "без выписки", "✓Открыть", "Не нужна", "К компенсацииИзменить"],
    ["10.11.2026", "Учебная гостиницаУчебная поездка", `5${nb}000,00${nb}₽`, "без выписки", "нет", "Не нужна", "К компенсацииИзменить"],
    ["05.11.2026", "Учебный поставщикУчебная подписка", `121,00${nb}€IVA 21 %: 21,00${nb}€ с базы 100,00${nb}€`, "без выписки", "нет", "Не нужна", "К компенсацииИзменить"],
    ["Итого за месяц", "", `5${nb}000,00${nb}₽171,00${nb}€`, "по валютам, без пересчёта", "", "", ""],
  ]);
  assert.deepEqual(await expenses.locator(".ledger-expense-total").allTextContents(), [`5${nb}000,00${nb}₽`, `171,00${nb}€`]);
  // One read: every expense with its originals and marks.
  assert.deepEqual(journal().filter(call => call.method.startsWith("expense")).sort(byCall), [
    { method: "expenses.compensationLedger", input: { year: 2026 } },
  ]);
  assert.deepEqual(await primaries(), ["Новый расход"]);
  await body.getByRole("tab", { name: "Общие", exact: true }).click();
  const general = body.getByRole("table", { name: "Расходы за ноябрь 2026" });
  await general.getByText("Учебный коворкинг", { exact: true }).waitFor();
  assert.deepEqual(await general.locator(".ledger-expense-total").allTextContents(), [`300,00${nb}€`]);
  await body.getByRole("tab", { name: "Проект Альфа", exact: true }).click();
  await expenses.getByText("Учебная гостиница", { exact: true }).waitFor();
  // An expense dated in October moves the table to October and says so.
  journal = since();
  await button("Новый расход").click();
  const form = body.getByRole("form", { name: "Новый расход" });
  await form.getByLabel("Поставщик", { exact: true }).fill("Учебная типография");
  await form.getByLabel("Дата расхода", { exact: true }).fill("30.10.2026");
  await form.getByLabel("Сумма расхода", { exact: true }).fill("12,50");
  await form.getByLabel("Основание", { exact: true }).fill("Учебные визитки");
  await button("Сохранить расход", form).click();
  const october = body.getByRole("table", { name: "Расходы за октябрь 2026" });
  await october.getByText("Учебная типография", { exact: true }).waitFor();
  assert.deepEqual(await body.locator(".ledger-notice").filter({ hasText: "Расход сохранён" }).first().textContent(), "Расход сохранён в октябре 2026.");
  assert.equal(await bar.getByRole("group", { name: "Расчётный месяц" }).locator("output").textContent(), "Октябрь 2026");
  // The expense and the context client who reimburses it are saved in one request.
  const saved = journal().find(call => call.method === "expenses.create");
  assert.deepEqual({ ...saved.input, expense: { ...saved.input.expense, id: "…" } }, { clientId: "client", expense: { id: "…", projectId: "alpha",
    currency: "EUR", supplier: "Учебная типография", date: "2026-10-30", minor: "1250", category: "other", basis: "Учебные визитки" } });
  await bar.getByRole("group", { name: "Расчётный месяц" }).getByRole("button", { name: "Следующий месяц" }).click();
  await expenses.getByText("Учебная гостиница", { exact: true }).waitFor();
  assert.equal(await body.getByText("Расход сохранён в октябре 2026.", { exact: true }).count(), 0);

  // Банк: the settlement account and the month on top, the operations table, «Сопоставить» in the row.
  journal = since();
  await open("Банковская сверка");
  const operations = body.getByRole("table", { name: "Операции к сверке" });
  await operations.getByText("Учебное поступление", { exact: true }).waitFor();
  await settle();
  show("bank", journal());
  assert.deepEqual(await operations.locator("thead th").allTextContents(), ["Дата", "Описание", "Сумма", "Предложенный счёт", "Комиссия", "Действия"]);
  assert.deepEqual((await cells(operations, 3)).map(row => row.slice(1)), [["Учебная комиссия", `−3,00${nb}€`], ["Учебное поступление", `59,50${nb}€`]]);
  assert.deepEqual(journal().filter(call => call.method.startsWith("bank.")),
    [{ method: "bank.unmatched", input: { account: "bank-main", clientId: "client", contractId: "deal" } }]);
  assert.equal(await body.getByRole("form", { name: "Загрузка выписки" }).count(), 0, "форма выписки скрыта до кнопки");

  // Налоги, квартал и архив принадлежат предпринимателю: тот же расчёт при любом выбранном клиенте.
  // Whatever client is chosen, the screen reads the business through its own autónomo contract and sends these calls.
  const reporting = async (section, region, prefixes, expected) => {
    const results = [];
    for (const choice of ["client", "other", ""]) {
      // The bar of a reporting section shows the business only: the client is chosen elsewhere.
      await open("Месяц договора");
      await client.selectOption(choice);
      const log = since();
      await open(section);
      if (await taxpayer.inputValue() !== "biz") await taxpayer.selectOption("biz");
      await body.getByRole(region.role, { name: region.name }).first().waitFor();
      await settle();
      const entries = log();
      show(`${section} · ${choice || "без клиента"}`, entries);
      results.push({
        taxpayer: await taxpayer.inputValue(),
        text: await body.getByRole(region.role, { name: region.name }).first().textContent(),
        taxpayerIds: [...new Set(entries.map(call => call.input?.taxpayerId).filter(Boolean))],
        reporting: entries.filter(call => call.method === "workspace.reporting").at(-1)?.input,
        calls: entries.filter(call => prefixes.some(prefix => call.method.startsWith(prefix))).sort(byCall),
      });
    }
    for (const result of results) {
      assert.equal(result.taxpayer, "biz", `${section}: предприниматель`);
      assert.equal(result.text, results[0].text, `${section}: тот же расчёт при другом клиенте`);
      for (const id of result.taxpayerIds) assert.equal(id, "biz", `${section}: запросы по предпринимателю`);
      assert.deepEqual(result.reporting, { clientId: "client", contractId: "deal" }, `${section}: отчётность через договор предпринимателя`);
      assert.deepEqual(result.calls, [...expected].sort(byCall), `${section}: запросы экрана`);
    }
    return results[0];
  };
  const tax = await reporting("Налоговое планирование", { role: "table", name: "Версии прогноза" }, ["taxPlanning."], [
    { method: "taxPlanning.profiles", input: { taxpayerId: "biz" } }, { method: "taxPlanning.scenarios", input: { taxpayerId: "biz" } },
    { method: "taxPlanning.calendar", input: { taxpayerId: "biz" } },
    { method: "taxPlanning.notifications", input: { taxpayerId: "biz" } },
    { method: "taxPlanning.forecasts", input: { taxpayerId: "biz", after: 0, limit: 100 } },
  ]);
  assert.deepEqual(tax.taxpayerIds, ["biz"]);
  assert.deepEqual(await cells(body.getByRole("table", { name: "Версии прогноза" }), 1).then(rows => rows.map(([cell]) => cell.split(" · ").slice(0, 2))),
    [["30.09.2026", "Базовый прогноз"]]);
  await reporting("Архив AEAT", { role: "table", name: "Записи периода" }, ["taxArchive.", "export."], [
    { method: "export.listArchivedQuarters", input: {} }, { method: "taxArchive.get", input: { id: "q3" } },
    ...["declaration", "submission", "payment", "request", "answer", "document", "package"]
      .map(kind => ({ method: "taxArchive.list", input: { kind, periodId: "q3", after: 0, limit: 100 } })),
  ]);
  assert.deepEqual(await body.getByRole("table", { name: "Записи периода" }).locator("thead th").allTextContents(),
    ["Запись", "Дата", "Подробности", "Действия"]);
  const quarter = { projectId: "alpha", taxpayerId: "biz", year: 2026, quarter: 4 };
  await reporting("Квартальный пакет", { role: "list", name: "Готовность пакета" }, ["export."], [
    { method: "export.quarterReadiness", input: quarter }, { method: "export.listQuarters", input: quarter },
    { method: "export.listArchivedQuarters", input: {} },
  ]);
  await open("Месяц договора");
  await client.selectOption("client");

  // Резервные копии: the latest copy as figures, the copies as a table, restore apart.
  await open("Резервные копии");
  await body.getByRole("table", { name: "Снимки" }).waitFor();
  assert.deepEqual(await body.getByRole("table", { name: "Снимки" }).locator("thead th").allTextContents(),
    ["Дата", "Снимок", "Состояние", "Действия"]);

  // Every screen with its forms, dialogs and disclosures open, at three widths and in both themes.
  const taxDisclosure = name => body.locator("summary", { hasText: name });
  const scenes = [
    ["Расходы и компенсации", "таблица", async () => {}, async () => {}],
    ["Расходы и компенсации", "новый-расход", async () => {
      await button("Новый расход").click();
      await body.getByRole("form", { name: "Новый расход" }).waitFor();
    }, async () => button("Отменить").click()],
    ["Расходы и компенсации", "изменение", async () => {
      await body.getByRole("button", { name: "Изменить", exact: true }).first().click();
      await body.getByRole("form", { name: /^Изменить расход / }).waitFor();
    }, async () => button("Отменить").click()],
    ["Расходы и компенсации", "общие", async () => {
      await body.getByRole("tab", { name: "Общие", exact: true }).click();
      await body.getByText("Учебный коворкинг", { exact: true }).waitFor();
    }, async () => body.getByRole("tab", { name: "Проект Альфа", exact: true }).click()],
    ["Банковская сверка", "операции", async () => {}, async () => {}],
    ["Банковская сверка", "выписка", async () => {
      await button("Загрузить выписку").click();
      await body.getByRole("form", { name: "Загрузка выписки" }).waitFor();
    }, async () => button("Закрыть").click()],
    ["Банковская сверка", "сопоставление", async () => {
      await body.getByRole("button", { name: /^Сопоставить операцию .*59,50/ }).click();
      await body.getByLabel("Причина учёта без счёта").waitFor();
    }, async () => button("Отменить").click()],
    ["Налоговое планирование", "сводка", async () => {}, async () => {}],
    ["Налоговое планирование", "сценарий", async () => {
      await taxDisclosure("Новый сценарий доходов и расходов").click();
      await body.getByLabel("Описание сценария").waitFor();
    }, async () => taxDisclosure("Новый сценарий доходов и расходов").click()],
    ["Налоговое планирование", "подтверждение", async () => {
      await taxDisclosure("Подтверждение gestoría").click();
      await body.locator("details[open] > summary", { hasText: "Подтверждение gestoría" }).waitFor();
    }, async () => taxDisclosure("Подтверждение gestoría").click()],
    ["Квартальный пакет", "готовность", async () => {}, async () => {}],
    ["Архив AEAT", "записи", async () => {}, async () => {}],
    ["Архив AEAT", "файл", async () => {
      await button("Добавить файл").click();
      await button("Сохранить файл").waitFor();
    }, async () => button("Добавить файл").click()],
    ["Архив AEAT", "запись", async () => {
      await button("Новая запись").click();
    }, async () => button("Новая запись").click()],
    ["Резервные копии", "копии", async () => {}, async () => {}],
    ["Резервные копии", "восстановление", async () => {
      await button("Проверить копию").click();
      await body.getByText("Проверка пройдена.", { exact: true }).waitFor();
      await button("Подготовить восстановление").click();
      await page.getByRole("dialog").waitFor();
    }, async () => page.keyboard.press("Escape")],
  ];
  const sweep = async (name, tag) => {
    for (const width of [1440, 1163, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} · ${tag} · ${width} · ${theme}: прокрутка вбок`);
        // A date in a kit table stays on one line: «31.10.2026», never «31.10.20» over «26».
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".ledger-data-table td")].flatMap(cell => {
          const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          const wrapped = [];
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!/^\d{2}\.\d{2}\.\d{4}$/.test(node.textContent.trim())) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) wrapped.push(node.textContent);
          }
          return wrapped;
        })), [], `${name} · ${tag} · ${width} · ${theme}: дата переносится`);
        assert.ok((await primaries()).length <= 1, `${name} · ${tag} · ${width}: одна главная кнопка (${await primaries()})`);
        // Figures are never cut by their column, and a badge in a stacked row keeps its own width.
        assert.deepEqual(await body.locator(".ledger-metric dd").evaluateAll(values => values.filter(value => {
          const range = document.createRange();
          range.selectNodeContents(value);
          const cell = value.closest(".ledger-metric").getBoundingClientRect();
          return range.getBoundingClientRect().right > cell.right + 1;
        }).map(value => value.textContent)), [], `${name} · ${tag} · ${width}: значения метрик целиком`);
        assert.deepEqual(await body.locator(".ledger-data-table .ledger-badge").evaluateAll(badges => badges.filter(badge => badge.getBoundingClientRect().width > 240 || badge.getBoundingClientRect().height > 40)
          .map(badge => badge.textContent)), [], `${name} · ${tag} · ${width}: бейджи по своему размеру`);
        if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `${name}-${tag}-${width}-${theme}.png`.replace(/\s+/g, "_")) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  for (const [section, tag, showScene, hide] of scenes) {
    await open(section);
    if (["Налоговое планирование", "Квартальный пакет", "Архив AEAT"].includes(section) && await taxpayer.inputValue() !== "biz") await taxpayer.selectOption("biz");
    await showScene();
    await sweep(section, tag);
    await hide();
  }
  assert.deepEqual(errors, []);

  // Настройки: access, both businesses, Jira, the folded variables, the way back.
  // Reached from the client card, in the same session.
  await open("Клиенты");
  await body.getByRole("link", { name: "Изменить предпринимателя", exact: true }).click();
  assert.equal(new URL(page.url()).pathname, settingsPath);
  const settingsPage = page;
  await settingsPage.getByRole("heading", { name: "Подключения Jira", exact: true }).waitFor();
  // With the archive open the settings end with both official sources' state (rates history slice) and the calls' times.
  await settingsPage.getByRole("heading", { name: "Диагностика", exact: true }).waitFor();
  assert.deepEqual(await settingsPage.locator(".ledger-settings-section > h2").allTextContents(),
    ["Доступ", "Предприниматели", "Подключения Jira", "Официальные курсы", "Диагностика"]);
  assert.deepEqual(await settingsPage.locator(".ledger-settings-business h3").allTextContents(),
    ["Компания проверки · autónomo", "Вторая компания · Контур договоров не задан"]);
  await settingsPage.getByRole("button", { name: "← В «Макош Расчёты»", exact: true }).waitFor();
  const variables = settingsPage.locator("summary", { hasText: "Серверные переменные" });
  for (const [tag, toggle] of [["разделы", async () => {}], ["переменные", async () => variables.click()]]) {
    await toggle();
    for (const width of [1440, 1163, 390]) {
      await settingsPage.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await settingsPage.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await settingsPage.waitForTimeout(100);
        assert.equal(await settingsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Настройки · ${tag} · ${width} · ${theme}`);
        // No field is cut: every input fits its card.
        const clipped = await settingsPage.locator(".ledger-settings-business input, .ledger-settings-business select").evaluateAll(controls =>
          controls.filter(control => { const box = control.getBoundingClientRect(); const card = control.closest(".ledger-settings-business").getBoundingClientRect();
            return box.width < 40 || box.right > card.right + 1; }).length);
        assert.equal(clipped, 0, `Настройки · ${width}: поля помещаются`);
        if (shots) await settingsPage.screenshot({ fullPage: true, path: resolve(shots, `Настройки-${tag}-${width}-${theme}.png`) });
      }
    }
  }
  assert.deepEqual(errors, []);
});
