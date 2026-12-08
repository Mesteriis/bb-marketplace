// K1b/K1c screens against the real server on the native-workspace stand (variables: tests/native-workspace/README.md):
// a conflict of numbers (an invoice of the earlier way typed № 2 before the series, a carried-over № 2 of another
// amount) with the «не сверены» warning on «Обзор» and in the client's card and the owner's word; the contract's series
// in its card started from the keyboard through the preview dialog; invoice lines with kinds, the documents at an
// invoice, a rectifying invoice on a part; a carried-over invoice above the start «вне серии» — each at 1440, 1163 and
// 390 px in both themes without a horizontal scroll.
// LEDGER_K1C_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";

const shots = process.env.LEDGER_K1C_SHOTS;
const digest = value => createHash("sha256").update(value).digest("hex");
// Fixed clocks: the server runs in this process with Date mocked (as the settlements fixture does), the browser with
// Playwright's fixed time — both on 21.12.2026.
const now = new Date("2026-12-21T10:00:00Z");
const year = 2026;
const today = "21.12.2026";

async function seed(rpc, token, bb) {
  const blob = Buffer.from("%PDF-1.4\n% archived\n");
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", year, 1, `${year}-01`, "EUR", "100000", Buffer.from("{}"), digest(Buffer.from("{}")), blob, digest(blob));
  for (const row of [
    { kind: "business", id: "biz", name: "Synthetic Autónomo", taxId: "X1234567L", address: "Calle Falsa 1, Valencia" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки", country: "DE", taxId: "DE999999999", taxKind: "eu_business",
      address: "Musterstraße 1, 10115 Berlin" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки", importedArchive: "test-archive", conversion: { kind: "none" } },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "BBVA" });
  // Before the series: November closed (one hour at 3 000,00 €) and its invoice issued the earlier way with a typed № 2;
  // the archive carries a № 2 of another amount — a conflict of numbers.
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "300000", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
  ]) await rpc("registry.add", { token, ...row });
  // October closed too and not billed: the owner's usual path takes it to a draft on the screen. An expense to compensate.
  createTimeStore(bb.storage.database()).insert({ id: "w0", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-10-14T08:00:00Z", seconds: 3600, comment: "" });
  const october = await rpc("billing.preview", { token, contractId: "deal", month: "2026-10", compensations: [] });
  await rpc("billing.close", { token, contractId: "deal", month: "2026-10", compensations: [], expectedVersion: 0, expectedDigest: october.digest });
  await rpc("expenses.create", { token, clientId: "client", expense: { projectId: "_general", id: "trip-1", supplier: "Синтетический перевозчик",
    category: "other", date: "2026-11-03", minor: "18000", currency: "EUR", basis: "Поездка к клиенту" } });
  createTimeStore(bb.storage.database()).insert({ id: "w1", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds: 3600, comment: "" });
  const preview = await rpc("billing.preview", { token, contractId: "deal", month: "2026-11", compensations: [] });
  await rpc("billing.close", { token, contractId: "deal", month: "2026-11", compensations: [], expectedVersion: 0, expectedDigest: preview.digest });
  await rpc("billing.attach", { token, contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "invoice-2.pdf", number: "2",
    issuedOn: "2026-12-05", channel: "Makosh Ledger", reference: "REF-2", contentBase64: Buffer.from("%PDF-1.4\n% issued\n").toString("base64") });
  const second = Buffer.from("%PDF-1.4\n% archived 2\n");
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", year, 2, `${year}-02`, "EUR", "40000", Buffer.from("{}"), digest(Buffer.from("{}")), second, digest(second));
}

test("K1c на стенде: конфликт и «не сверены», серия с клавиатуры, строки, документы, исправительный счёт, «вне серии» — три ширины, обе темы", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token, bb);
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: now.toISOString() }, workspacePath);
  if (shots) await mkdir(shots, { recursive: true });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await body.getByRole("heading", { name: "Обзор", level: 1, exact: true }).waitFor();
  await bar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("client");
  await bar.getByText("Договор проверки").first().waitFor();
  const open = async section => {
    if (!(await nav.isVisible())) await page.getByRole("button", { name: "Панель разделов BB" }).click();
    await nav.getByRole("button", { name: section, exact: true }).click();
    await body.getByRole("heading", { name: section, level: 1, exact: true }).waitFor();
  };
  const button = (name, scope = body) => scope.getByRole("button", { name, exact: true });
  /** Presses a button from the keyboard: focus, then Enter. */
  const press = async locator => {
    await locator.focus();
    await page.keyboard.press("Enter");
  };
  const look = async tag => {
    for (const width of [1440, 1163, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tag} · ${width} · ${theme}: прокрутка вбок`);
        if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `k1c-${tag}-${width}-${theme}.png`) });
      }
    }
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.setViewportSize({ width: 1440, height: 1000 });
  };

  // The conflict of numbers waits for the owner: «не сверены» on «Обзор» and in the client's card; the owner's word.
  await body.getByText(/^Взаиморасчёты не сверены: 1 расхождение — цифры могут быть неверны/u).first().waitFor();
  await look("обзор-не-сверены");
  await open("Клиенты");
  await body.getByText(/^Взаиморасчёты не сверены: 1 расхождение/u).first().waitFor();
  await look("клиент-не-сверены");
  await open("Счета");
  const settlements = body.getByRole("region", { name: "Документы и взаиморасчёты" });
  const conflict = settlements.getByRole("region", { name: "Конфликт номера 2" }).or(settlements.getByLabel("Конфликт номера 2"));
  await conflict.first().getByText(new RegExp(`^Два разных счёта с номером 2 за ${year} год`, "u")).waitFor();
  await look("конфликт");
  await press(button("Действует выпущенный в Ledger", settlements));
  await press(page.getByRole("dialog", { name: "Действует выпущенный в Ledger?" }).getByRole("button", { name: /^Подтвердить/u }));
  await settlements.getByText(/^Решение по номеру 2 сохранено/u).waitFor();
  await settlements.getByText(/^Регистр сверен с документами/u).waitFor();

  // The contract's card: the series from the keyboard, through the preview dialog.
  await open("Договоры");
  const series = body.getByRole("region", { name: "Серия счетов договора" });
  const facts = () => series.locator(".ledger-series-facts div").evaluateAll(rows => rows.map(row => [row.querySelector("dt").textContent, row.querySelector("dd").textContent]));
  await series.locator(".ledger-series-facts").waitFor();
  assert.deepEqual(await facts(), [["Код серии", "Не задан"], ["Последний номер до Ledger", "Не задан"], ["Следующий номер", "—"]]);
  await press(button("Задать код серии", series));
  const code = series.getByLabel("Код серии", { exact: true });
  await code.focus();
  await page.keyboard.type("deal");
  assert.equal(await code.inputValue(), "DEAL");
  await series.getByLabel("Последний номер до Ledger", { exact: true }).fill("2");
  await look("серия-форма");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Изменить серию счетов?" });
  await dialog.getByRole("list", { name: "Что изменится" }).getByText("— → DEAL", { exact: true }).waitFor();
  await dialog.getByText("№№ 1, 2", { exact: true }).waitFor();
  await look("серия-диалог");
  await press(dialog.getByRole("button", { name: "Подтвердить", exact: true }));
  await series.getByText("Серия счетов: DEAL.", { exact: true }).waitFor();
  await series.locator(".ledger-series-facts").getByText(`DEAL/${year}/3`, { exact: true }).waitFor();
  assert.deepEqual(await facts(), [["Код серии", "DEAL"], ["Последний номер до Ledger", `${year} — № 2`], ["Следующий номер", `DEAL/${year}/3`]]);

  // «Счета»: an invoice of two lines with kinds, its documents, a rectifying invoice on a part, the print.
  await open("Счета");
  await settlements.getByText(new RegExp(`^Серия счетов: DEAL · следующий номер DEAL/${year}/3`, "u")).waitFor();
  await press(button("Новый счёт", settlements));
  await settlements.getByText("будет присвоен при выпуске", { exact: true }).waitFor();
  await settlements.getByLabel("Дата выпуска", { exact: true }).fill(today);
  await settlements.getByLabel("Вид строки 1", { exact: true }).selectOption("other");
  await settlements.getByLabel("Описание строки 1", { exact: true }).fill("Консультации, ноябрь");
  await settlements.getByLabel("Сумма", { exact: true }).fill("5 854,68");
  await press(button("Добавить строку", settlements));
  await settlements.getByLabel("Вид строки 2", { exact: true }).selectOption("markup");
  await settlements.getByLabel("Описание строки 2", { exact: true }).fill("Надбавка по согласованию");
  await settlements.getByLabel("Сумма", { exact: true }).nth(1).fill("2 001,32");
  // Form 2, item 3: quantity and unit price; a product that is not the sum is refused with the server's words.
  await settlements.getByLabel("Количество", { exact: true }).nth(1).fill("16 h");
  await settlements.getByLabel("Цена за единицу", { exact: true }).nth(1).fill("125");
  await press(button("Сохранить черновик", settlements));
  await settlements.getByText("Строка 2: 16 h × 125,00 EUR = 2000,00 EUR, а сумма строки — 2001,32 EUR. Исправьте количество, цену или сумму.", { exact: true }).waitFor();
  await settlements.getByLabel("Цена за единицу", { exact: true }).nth(1).fill("125,0825");
  await look("счёт-строки");
  // At 1440 (review 1 of the form, finding 8): quantity and price in line with the amount, the description not narrowed.
  const geometry = await settlements.locator(".ledger-settlement-line").nth(1).evaluate(line => {
    const bottom = label => [...line.querySelectorAll(".ledger-field")].find(field => field.textContent.startsWith(label))
      .querySelector("input, select, output").getBoundingClientRect();
    return { amount: bottom("Сумма").bottom, quantity: bottom("Количество").bottom, price: bottom("Цена за единицу").bottom,
      description: bottom("Описание строки 2").width };
  });
  assert.deepEqual([geometry.quantity, geometry.price], [geometry.amount, geometry.amount], JSON.stringify(geometry));
  assert.ok(geometry.description >= 260, JSON.stringify(geometry));
  await press(button("Сохранить черновик", settlements));
  await settlements.getByText("Черновик счёта сохранён: проверьте его и выпустите.", { exact: true }).waitFor();
  await press(button(`Карточка черновика от ${today}`, settlements));
  await press(button("Выпустить счёт", settlements));
  await press(page.getByRole("dialog", { name: "Выпустить счёт?" }).getByRole("button", { name: "Выпустить", exact: true }));
  await settlements.getByText("Счёт выпущен с номером серии договора и проведён.", { exact: true }).waitFor();
  const table = settlements.getByRole("table", { name: "Счета договора" });
  await table.getByText(`DEAL/${year}/3`, { exact: true }).waitFor();
  await press(button("Акт выполненных работ", settlements));
  const documentDialog = page.getByRole("dialog", { name: `Создать акт выполненных работ № DEAL/${year}/3/1?` });
  await documentDialog.getByRole("list", { name: "Содержание документа" }).getByText("Консультации, ноябрь", { exact: true }).waitFor();
  await look("документ-диалог");
  await press(documentDialog.getByRole("button", { name: "Создать", exact: true }));
  await settlements.getByText(`Акт выполненных работ DEAL/${year}/3/1 создан.`, { exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await press(button("Печать счёта", settlements));
  const printed = await download;
  assert.equal(printed.suggestedFilename(), `DEAL-${year}-3.pdf`);
  const { extractText, getDocumentProxy } = await import("unpdf");
  const printedText = String((await extractText(await getDocumentProxy(new Uint8Array(await readFile(await printed.path()))), { mergePages: true })).text).replace(/\s+/gu, " ");
  assert.ok(/Надбавка по согласованию 16 h 125[.,]0825 EUR 2[.,]001[.,]32 EUR/u.test(printedText), printedText);
  await press(button("Исправить часть", settlements));
  const rectify = page.getByRole("dialog", { name: `Исправительный счёт к № DEAL/${year}/3` });
  await rectify.getByLabel("Уменьшить на", { exact: true }).fill("1 000");
  await rectify.getByLabel("Причина", { exact: true }).fill("Скидка по согласованию");
  await press(rectify.getByRole("button", { name: "Показать исправление", exact: true }));
  await rectify.getByText(new RegExp(`^DEAL/${year}/R/1: −1\u00a0000,00\u00a0€, итог счёта после исправления — 6\u00a0856,00\u00a0€`, "u")).waitFor();
  await look("исправительный-диалог");
  await press(rectify.getByRole("button", { name: `Выпустить DEAL/${year}/R/1`, exact: true }));
  await settlements.getByText(`Исправительный счёт DEAL/${year}/R/1 выпущен.`, { exact: true }).waitFor();
  await settlements.getByRole("list", { name: "Исправительные счета" }).getByText(new RegExp(`^DEAL/${year}/R/1 · исправительный от ${today.replaceAll(".", "\\.")}`, "u")).waitFor();
  await settlements.getByRole("list", { name: "Документы при счёте" }).getByText(`DEAL/${year}/3/1 · Акт выполненных работ`, { exact: true }).waitFor();
  await look("счёт-документы");

  // The owner's usual month: «Счёт из закрытого месяца» → a draft of the calculation line → a markup and a compensation
  // → saved → issued, from the keyboard.
  await press(button("Счёт из закрытого месяца", settlements));
  const fromMonth = settlements.getByRole("form", { name: "Счёт из закрытого месяца" });
  await fromMonth.getByLabel("Закрытый месяц", { exact: true }).selectOption("2026-10");
  await press(button("Создать черновик", fromMonth));
  await settlements.getByText("Черновик из закрытого месяца создан: добавьте надбавку или компенсации и выпустите.", { exact: true }).waitFor();
  const editor = settlements.getByRole("form", { name: "Черновик счёта" });
  await editor.getByText("Расчёт месяца 2026-10 · версия 1", { exact: true }).waitFor();
  await press(button("Добавить строку", editor));
  await editor.getByLabel("Вид строки 2", { exact: true }).selectOption("markup");
  await editor.getByLabel("Описание строки 2", { exact: true }).fill("Надбавка по согласованию");
  await editor.getByLabel("Сумма", { exact: true }).nth(1).fill("100,00");
  await editor.getByLabel("Расход к компенсации", { exact: true }).selectOption({ index: 1 });
  await press(button("Добавить компенсацию", editor));
  await editor.getByLabel("Описание строки 3", { exact: true }).waitFor();
  assert.equal(await editor.getByLabel("Описание строки 3", { exact: true }).inputValue(), "Компенсация: Синтетический перевозчик");
  // Tax audit 23: the compensation's kind — a cost billed on (in the IVA base), not a suplido.
  await editor.getByLabel("Вид компенсации", { exact: true }).selectOption("rebilled");
  await editor.getByLabel("Дата выпуска", { exact: true }).fill(today);
  await look("черновик-из-месяца");
  await press(button("Сохранить черновик", editor));
  await settlements.getByText("Черновик сохранён: проверьте его и выпустите.", { exact: true }).waitFor();
  await press(button("Выпустить счёт", settlements));
  // Tax audit 20: a past month without the operation's date is counted by the issue's — the preview says so, the owner confirms.
  const issuing = page.getByRole("dialog", { name: "Выпустить счёт?" });
  await issuing.getByText(/^Период работ 2026-10 раньше месяца выпуска, а дата операции не задана/u).waitFor();
  await issuing.getByLabel("Выпустить с учётом предупреждений", { exact: true }).check();
  await press(issuing.getByRole("button", { name: "Выпустить", exact: true }));
  await settlements.getByText("Счёт выпущен с номером серии договора и проведён.", { exact: true }).waitFor();
  await table.getByText(`DEAL/${year}/4`, { exact: true }).waitFor();
  // «Счета за год» reads the same catalog: the invoices issued in Ledger are there, October is no longer «Не выставлен»
  // (the block reads on opening the section).
  await open("Обзор");
  await open("Счета");
  const yearBlock = body.getByRole("region", { name: "Счета за год" });
  await yearBlock.getByText(`DEAL/${year}/4`, { exact: true }).waitFor();
  assert.equal(await yearBlock.getByText("Не выставлен", { exact: true }).count(), 0);

  // The export brings a № 3 of the archive after the series gave № 3: it stays the contract's invoice, «вне серии».
  const third = Buffer.from("%PDF-1.4\n% archived 3\n");
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", year, 3, `${year}-03`, "EUR", "40000", Buffer.from("{}"), digest(Buffer.from("{}")), third, digest(third));
  await open("Обзор");
  await open("Счета");
  await table.getByText("3 · вне серии", { exact: true }).waitFor();
  await table.getByText(`DEAL/${year}/3`, { exact: true }).waitFor();
  await look("вне-серии");
  assert.deepEqual(errors, []);
});
