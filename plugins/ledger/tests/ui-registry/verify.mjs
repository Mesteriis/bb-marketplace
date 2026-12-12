// «Клиенты», «Договоры», «Документы», «Счета» and «История» against the real server, on the native-workspace stand
// (variables: tests/native-workspace/README.md). Columns and their order, date and money formats, the RPCs behind row
// actions (the stand's request journal), every form and disclosure open at 1440, 1163 and 390 px in both themes.
// LEDGER_REGISTRY_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_REGISTRY_SHOTS;
const nb = "\u00a0";
const pdf = Buffer.from("%PDF-1.4\n% synthetic\n").toString("base64");

async function seed(rpc, token, bb) {
  // The MacTower archive of the contract: one year with invoices in euros and in roubles.
  const blob = Buffer.from("%PDF-1.4\n% archived\n");
  const digest = value => createHash("sha256").update(value).digest("hex");
  const insertInvoice = bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const [number, period, currency, minor] of [[11, "2026-09", "EUR", "717500"], [12, "2026-10", "RUB", "29000000"], [13, "2026-11", "EUR", "100000"]]) {
    insertInvoice.run("test-archive", 2026, number, period, currency, minor, Buffer.from("{}"), digest(Buffer.from("{}")), blob, digest(blob));
  }
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки", legalName: "Учебная компания S.L.",
      address: "Учебная улица, 1", country: "ES", taxId: "B00000000", taxKind: "es_business" },
    { kind: "client", id: "other", businessId: "biz", name: "Второй клиент" },
    { kind: "project", id: "alpha", clientId: "client", name: "Проект Альфа", jiraInstance: "test", jiraProjectKey: "ALPHA" },
    { kind: "project", id: "beta", clientId: "client", name: "Проект Бета" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки", paymentTermDays: 15, importedArchive: "test-archive",
      conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Пункт 4 договора" } },
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-01-01", source: "Учебные условия" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "alpha", minor: "290000", currency: "RUB", unit: "hour",
      source: "Приложение 1", startsOn: "2026-01-01", endsBefore: null },
    { kind: "signedFile", id: "signed", versionId: "deal-v1", signedOn: "2026-01-02", name: "signed.pdf",
      contentType: "application/pdf", contentBase64: pdf },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "BBVA" });
  for (const doc of [
    { id: "doc-contract", title: "Учебный договор", type: "contract", date: "2026-12-02", counterparty: "Клиент проверки" },
    { id: "doc-letter", title: "Учебное письмо", type: "letter", date: "2026-11-15" },
    { id: "doc-closed", title: "Старая справка", type: "certificate", date: "2025-03-01" },
  ]) await rpc("documents.add", { token, ...doc, name: `${doc.id}.pdf`, contentBase64: pdf });
  await rpc("documents.close", { token, id: "doc-closed" });
  // A second list page: a hundred other documents, then the only registration document.
  for (let index = 0; index < 100; index++) {
    await rpc("documents.add", { token, id: `zz-${String(index).padStart(3, "0")}`, title: `Прочий документ ${index}`, type: "other",
      date: "2026-01-05", name: `zz-${index}.pdf`, contentBase64: pdf });
  }
  await rpc("documents.add", { token, id: "zzz-registration", title: "Учебная постановка на учёт", type: "registration",
    date: "2026-01-10", name: "registration.pdf", contentBase64: pdf });
}

test("реестр и документы: колонки, форматы, действия строк и формы на трёх ширинах", { timeout: 300_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  // 150 older journal entries come before the seed: the feed reads from the end and pages back.
  const insert = bb.storage.database().prepare(`INSERT INTO ledger_registry_journal (actor_id, at, kind, record_id, action, before_body, after_body)
    VALUES ('owner', ?, 'business', ?, 'add', NULL, ?)`);
  for (let index = 1; index <= 150; index++) {
    insert.run(`2025-01-01T${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`, `old-${index}`,
      JSON.stringify({ kind: "business", id: `old-${index}`, name: `Старая запись ${index}` }));
  }
  await seed(rpc, token, bb);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-12-02T10:00:00Z" }, workspacePath + "/month");
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await sectionShown(page, "Месяц договора");
  await bar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
  await bar.getByText("Договор проверки").first().waitFor();
  const open = async section => {
    if (!(await nav.isVisible())) await page.getByRole("button", { name: "Панель разделов BB" }).click();
    await openSection(page, section);
    await sectionShown(page, section);
  };
  const button = (name, scope = body) => scope.getByRole("button", { name, exact: true });
  const since = () => { const start = calls.log.length; return () => calls.log.slice(start); };
  // One primary action on the screen; «Новый счёт» of the top bar belongs to the shell.
  const primaries = () => body.locator("main").locator('[data-rank="primary"], .ledger-record-primary, .lw-primary').filter({ visible: true }).allTextContents();
  const cells = (table, count) => table.locator("tbody tr:not(.ledger-table-detail):not(.ledger-table-group)").evaluateAll((rows, count) =>
    rows.map(row => [...row.cells].slice(0, count).map(cell => cell.firstChild?.nodeType === 3 || !cell.children.length
      ? cell.textContent : [...cell.childNodes].map(node => node.textContent).join(""))), count);

  // Клиенты: the list, the card, the projects table; one primary.
  await open("Клиенты");
  const list = body.getByRole("list", { name: "Клиенты", exact: true });
  await list.getByText("Второй клиент", { exact: true }).waitFor();
  await body.getByText(/^Сумма в строке — выставлено в /u).waitFor();
  assert.deepEqual(await list.locator("li").evaluateAll(items => items.map(row => [row.querySelector(".ledger-row-title").textContent,
    row.querySelector(".ledger-row-detail").textContent, row.querySelector(".ledger-row-meta").textContent, row.getAttribute("aria-current")])), [
    // The month's invoices stand at the row's end (none in the month — a dash); the projects' count reads in the detail.
    ["Клиент проверки", "Autónomo · ES · 2 проекта", "—", "true"], ["Второй клиент", "Контур не задан · Нет проектов", "—", null],
  ]);
  const card = body.getByRole("region", { name: "Клиент Клиент проверки", exact: true });
  assert.deepEqual(await card.locator(".ledger-contract-facts div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])), [
    ["Предприниматель", "Компания проверки"], ["Юридическое название", "Учебная компания S.L."], ["Адрес", "Учебная улица, 1"],
    ["Страна", "ES"], ["Налоговый номер", "B00000000"], ["Тип для налогов", "Испания, компания или предприниматель"],
  ]);
  const projects = card.getByRole("table", { name: "Проекты клиента" });
  assert.deepEqual(await projects.locator("thead th").allTextContents(), ["Название", "Ключ Jira", "Подключение", "Задачи для встреч", "Действия"]);
  await page.waitForFunction(() => ![...document.querySelectorAll('table[aria-label="Проекты клиента"] tbody td')].some(cell => cell.textContent === "…"));
  assert.deepEqual(await cells(projects, 4), [["Проект Альфа", "ALPHA", "test", "0"], ["Проект Бета", "—", "Без Jira", "0"]]);
  assert.deepEqual(await primaries(), ["Новый клиент"]);
  assert.equal(await button("Изменить предпринимателя").count(), 0);

  // Договоры: facts, versions with the signed file, rates.
  await open("Договоры");
  const contract = body.getByRole("region", { name: "Договор Договор проверки" });
  assert.deepEqual(await contract.locator(".ledger-contract-facts div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent])), [
    ["Номер", "Договор проверки"], ["Срок оплаты", "15 дн."], ["Удержание IRPF", "Не задано"], ["Язык счетов", "По клиенту"], ["Правило пересчёта", "Курс ЦБ РФ с надбавкой 2 ₽ за евро"], ["Основание правила", "Пункт 4 договора"],
  ]);
  const versions = contract.getByRole("table", { name: "Версии договора" });
  assert.deepEqual(await versions.locator("thead th").allTextContents(), ["Номер", "Дата начала", "Основание", "Подписанный файл", "Действия"]);
  assert.deepEqual(await cells(versions, 3), [["Версия 1", "01.01.2026", "Учебные условия"]]);
  const rates = contract.getByRole("table", { name: "Ставки договора" });
  assert.deepEqual(await rates.locator("thead th").allTextContents(), ["Проект", "Ставка", "С", "До (исключая)", "Основание", "Действия"]);
  assert.deepEqual(await cells(rates, 5), [["Проект Альфа", `2${nb}900,00${nb}₽/ч`, "01.01.2026", "—", "Приложение 1"]]);
  let journal = since();
  const [signed] = await Promise.all([page.waitForEvent("download"), button("Открыть signed.pdf", versions).click()]);
  assert.equal(signed.suggestedFilename(), "signed.pdf");
  // The page's own call. Its neighbours' cards read the month 300 ms after any call of the page (the wide dashboard, W8):
  // that read may or may not have started by now, and it is not the page's.
  assert.deepEqual(journal().filter(call => call.method !== "workspace.overview"), [{ method: "registry.file", input: { id: "signed" } }]);

  // Документы: the table, the type filter, closed ones behind the toggle; «Открыть» reads the file.
  await open("Документы");
  const documents = body.getByRole("table", { name: "Документы" });
  await documents.getByText("Учебное письмо", { exact: true }).waitFor();
  assert.deepEqual(await documents.locator("thead th").allTextContents(), ["Дата", "Название", "Тип", "Контрагент", "Действия"]);
  assert.deepEqual((await cells(documents, 4)).slice(0, 2), [
    ["02.12.2026", "Учебный договор", "Договор", "Клиент проверки"], ["15.11.2026", "Учебное письмо", "Письмо", "—"],
  ]);
  // The type filter reads the remaining pages: the registration document sits on the second one.
  await body.getByLabel("Тип документов", { exact: true }).selectOption({ label: "Постановка на учёт" });
  await documents.getByText("Учебная постановка на учёт", { exact: true }).waitFor();
  assert.deepEqual(await cells(documents, 2), [["10.01.2026", "Учебная постановка на учёт"]]);
  assert.deepEqual(calls.log.filter(call => call.method === "documents.list").map(call => call.input),
    [{ includeClosed: false, query: "" }, { includeClosed: false, query: "", after: "zz-047" }, { includeClosed: false, query: "", after: "zz-097" }]);
  await body.getByLabel("Тип документов", { exact: true }).selectOption({ label: "Справка" });
  await body.getByText("Документов этого типа нет.", { exact: true }).waitFor();
  await body.getByLabel("Тип документов", { exact: true }).selectOption({ label: "Письмо" });
  assert.deepEqual(await cells(documents, 2), [["15.11.2026", "Учебное письмо"]]);
  await body.getByLabel("Тип документов", { exact: true }).selectOption({ index: 0 });
  journal = since();
  const [file] = await Promise.all([page.waitForEvent("download"), button("Открыть документ «Учебный договор»").click()]);
  assert.equal(file.suggestedFilename(), "doc-contract.pdf");
  assert.deepEqual(journal(), [{ method: "documents.file", input: { id: "doc-contract" } }]);
  await body.getByLabel("Показывать убранные").check();
  await documents.getByText("Старая справка", { exact: true }).waitFor();
  assert.deepEqual(await primaries(), ["Загрузить документ"]);

  // Счета: the year switcher; a year without invoices is one line; the year is read month by month.
  journal = since();
  await open("Счета");
  // The archive rows newest first, each in its currency; the year's totals apart per currency, never summed.
  const invoices = body.getByRole("table", { name: "Счета за 2026 год" });
  await invoices.getByText("Итого за 2026 год", { exact: true }).waitFor();
  assert.deepEqual(await invoices.locator("thead th").allTextContents(), ["Период", "Номер", "Дата", "Сумма", "Состояние", "Источник", "Действия"]);
  assert.deepEqual(await invoices.locator("tbody").first().locator("tr").evaluateAll(rows => rows.map(row => [...row.cells].slice(0, 6).map(cell => cell.textContent))), [
    ["Ноябрь 2026", "13", "—", `1${nb}000,00${nb}€`, "Архив MacTower", "MacTower"],
    ["Октябрь 2026", "12", "—", `290${nb}000,00${nb}₽`, "Архив MacTower", "MacTower"],
    ["Сентябрь 2026", "11", "—", `7${nb}175,00${nb}€`, "Архив MacTower", "MacTower"],
  ]);
  assert.deepEqual(await invoices.locator(".ledger-invoice-total").allTextContents(), [`290${nb}000,00${nb}₽`, `8${nb}175,00${nb}€`]);
  // Months are read side by side (four at a time), so the journal order may differ from the calendar.
  const months = journal().filter(call => call.method === "billing.latest").map(call => call.input).sort((a, b) => a.month.localeCompare(b.month));
  assert.deepEqual(months, Array.from({ length: 12 }, (_, index) => ({ contractId: "deal", month: `2026-${String(index + 1).padStart(2, "0")}` })));
  await body.getByRole("group", { name: "Год счетов" }).getByRole("button", { name: "Предыдущий год" }).click();
  await body.getByText("За 2025 год счетов нет.", { exact: true }).waitFor();
  await body.getByRole("group", { name: "Год счетов" }).getByRole("button", { name: "Следующий год" }).click();
  await invoices.getByText("Итого за 2026 год", { exact: true }).waitFor();

  // История: a feed by day with time, human text, section and object; the section filter.
  await open("История");
  const feed = body.getByRole("table", { name: "События по дням" });
  await feed.locator(".ledger-table-group").first().waitFor();
  assert.deepEqual(await feed.locator("thead th").allTextContents(), ["Время", "Событие", "Раздел", "Объект"]);
  const days = await feed.locator(".ledger-table-group").allTextContents();
  assert.ok(days.length > 0 && days.every(day => /^\d{2}\.\d{2}\.\d{4}$/.test(day) || /^(Сегодня|Вчера)/.test(day)), `Дни ленты: ${days}`);
  assert.deepEqual((await cells(feed, 4)).slice(0, 3).map(row => row.slice(1)), [
    ["Изменены расчёты договора", "Реестр", "Расчёты · Договор проверки"], ["Добавлен подписанный файл", "Реестр", "signed.pdf"],
    ["Добавлена ставка", "Реестр", "Ставка · Проект Альфа"],
  ]);
  // Newest first; «Показать ещё» reads the next older page with the cursor of the read one.
  const journalCalls = () => calls.log.filter(call => call.method === "registry.journal").map(call => call.input);
  assert.deepEqual(journalCalls(), [{ newestFirst: true, limit: 100 }]);
  assert.equal(await feed.getByText("Старая запись 1", { exact: true }).count(), 0);
  while (await feed.getByText("Старая запись 1", { exact: true }).count() === 0) await button("Показать ещё").click();
  assert.deepEqual(journalCalls().slice(1), [{ newestFirst: true, after: 61, limit: 100 }]);
  assert.equal(await button("Показать ещё").count(), 0);
  const sections = await body.getByLabel("Раздел", { exact: true }).locator("option").allTextContents();
  assert.ok(sections.includes("Все разделы"), `Разделы: ${sections}`);

  // Every screen with its forms and disclosures open, at three widths and in both themes.
  const scenes = [
    ["Клиенты", async () => {
      await button("Новый клиент").click();
      await body.getByRole("region", { name: "Новый клиент" }).getByLabel("Название", { exact: true }).waitFor();
    }, async () => button("Отменить").click()],
    ["Клиенты", async () => {
      await button("Задачи для встреч · Проект Альфа").click();
      await body.getByRole("region", { name: "Задачи для встреч · Проект Альфа" }).waitFor();
    }, async () => button("Задачи для встреч · Проект Альфа").click(), "задачи"],
    ["Клиенты", async () => {
      await button("Изменить проект Проект Альфа").click();
      await button("Сохранить проект").waitFor();
    }, async () => button("Отменить").click(), "проект"],
    ...[["Новая версия", "Сохранить версию", "версия"], ["Новая ставка", "Сохранить ставку", "ставка"], ["Изменить договор", "Сохранить договор", "договор"]]
      .map(([toggle, save, tag]) => ["Договоры", async () => {
        await button(toggle).click();
        await button(save).waitFor();
      }, async () => button(toggle).click(), tag]),
    ["Документы", async () => {
      await button("Загрузить документ").click();
      await body.getByRole("form", { name: "Загрузка документа" }).waitFor();
    }, async () => {}],
    ["Счета", async () => {}, async () => {}],
    ["История", async () => {}, async () => {}],
  ];
  for (const [section, show, hide, tag = "формы"] of scenes) {
    await open(section);
    await show();
    for (const width of [1440, 1163, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${section} · ${width} · ${theme}: прокрутка вбок`);
        assert.ok((await primaries()).length <= 1, `${section} · ${width}: одна главная кнопка (${await primaries()})`);
        if (section === "Клиенты" && tag === "формы") {
          const layout = await body.locator(".ledger-clients").evaluate(root => {
            const [listBox, cardBox] = [root.querySelector(".ledger-clients-list"), root.querySelector(".ledger-clients-card")].map(node => node.getBoundingClientRect());
            return cardBox.left >= listBox.right - 1;
          });
          assert.equal(layout, width !== 390, `Клиенты · ${width}: список и карточка ${width === 390 ? "друг под другом" : "рядом"}`);
        }
        if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `${section}-${tag}-${width}-${theme}.png`.replace(/\s+/g, "_")) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await hide();
  }
  assert.deepEqual(errors, []);
});
