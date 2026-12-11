import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { importedFixture, invoices } from "../billing/imported-fixture.ts";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(existsSync(resolve(here, "../../src/ui/billing-archive/index.ts")), "Экраны расчёта, счетов и архива ещё не реализованы");
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [resolve(here, "stand.mjs")],
  bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const archive = await importedFixture();
const calls = [];
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("record", (action, input) => calls.push([action, input]));
  archive.seed();
  const archiveCalls = [];
  await page.exposeFunction("archiveRpc", (method, input) => {
    archiveCalls.push(method);
    return archive.call(method, input);
  });
  await page.exposeFunction("revokeArchive", async () => assert.equal((await archive.revoke()).status, 204));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.evaluate(({ scopes, expiresAt }) => {
    window.archiveSession = { scopes, expiresAt };
  }, archive.session);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const label = name => page.getByLabel(name, { exact: true });
  // Time is not collected yet: the rate step waits, yet the rate can be confirmed now.
  const steps = page.getByRole("list", { name: "Закрытие месяца" });
  await steps.waitFor();
  assert.equal(await steps.locator(":scope > li").nth(2).getAttribute("data-state"), "waiting");
  assert.equal(await page.getByText("Форма ручного курса стенда", { exact: true }).count(), 0);
  await steps.getByRole("button", { name: "Подтвердить курс", exact: true }).click();
  await steps.locator(":scope > li").nth(2).getByText("Форма ручного курса стенда", { exact: true }).waitFor();
  await button("Собрать время").click();
  // With time and meetings done, the unconfirmed rate is the current step and its form is shown.
  assert.deepEqual(await steps.locator(":scope > li").evaluateAll(items => items.map(item =>
    [item.querySelector(".ledger-step-label").firstChild.textContent, item.dataset.state])), [
    ["Время собрано", "done"], ["Встречи разобраны", "done"], ["Курс подтверждён", "active"], ["Расчёт", "waiting"], ["Закрыт", "waiting"],
  ]);
  await steps.getByText("Производственный календарь месяца не подтверждён: укажите последний рабочий день и курс ЦБ вручную.",
    { exact: true }).waitFor();
  await steps.locator('[aria-current="step"]').getByText("Форма ручного курса стенда", { exact: true }).waitFor();
  assert.equal(await button("Подтвердить сумму").count(), 0);
  // The MacTower archive: one table per year with its total; «Открыть» downloads each original byte for byte.
  const archiveRegion = page.getByRole("region", { name: "Архив стенда" });
  const archiveRows = archiveRegion.locator("tbody").first().locator("tr");
  const rowsOf = () => archiveRows.evaluateAll(rows => rows.map(row => [...row.cells].slice(0, 6).map(cell => cell.textContent)));
  await archiveRegion.getByRole("table", { name: "Счета за 2026 год" }).waitFor();
  assert.deepEqual(await rowsOf(), [
    ["Октябрь 2026", "5", "—", "7\u00a0175,00\u00a0€", "Архив MacTower", "MacTower"],
    ["Сентябрь 2026", "3", "—", "220,00\u00a0£", "Архив MacTower", "MacTower"],
    ["Сентябрь 2026", "2", "—", "110,00\u00a0€", "Архив MacTower", "MacTower"],
  ]);
  assert.deepEqual(await archiveRegion.locator("tbody").nth(1).locator("td").evaluateAll(cells => cells.map(cell => cell.innerText)),
    ["Итого за 2026 год", "", "", "7\u00a0285,00\u00a0€\n220,00\u00a0£", "выставленные и архивные", "", ""]);
  assert.deepEqual(archiveCalls, ["billing.importedList"]);
  const downloadRow = async (index, { metadata, pdf }) => {
    const pending = page.waitForEvent("download");
    await archiveRows.nth(index).getByRole("button", { name: /^Открыть:/ }).click();
    const download = await pending;
    assert.equal(download.suggestedFilename(), `invoice-${metadata.year}-${metadata.number}.pdf`);
    assert.deepEqual(await readFile(await download.path()), pdf);
  };
  for (const index of [0, 1, 2]) await downloadRow(index, invoices[index]);
  await archiveRegion.getByRole("button", { name: "Предыдущий год" }).click();
  await archiveRegion.getByRole("table", { name: "Счета за 2025 год" }).waitFor();
  assert.deepEqual((await rowsOf()).map(row => row.slice(0, 2)), [["Ноябрь 2025", "5"], ["Февраль 2025", "1"]]);
  for (const index of [0, 1]) await downloadRow(index, invoices[index + 3]);
  await archiveRegion.getByRole("button", { name: "Предыдущий год" }).click();
  await archiveRegion.getByText("За 2024 год счетов нет.", { exact: true }).waitFor();
  assert.deepEqual(archiveCalls, ["billing.importedList", ...Array(3).fill("billing.importedFile"), "billing.importedList",
    ...Array(2).fill("billing.importedFile"), "billing.importedList"]);
  await button("Проверенный курс").click();
  await page.getByText("980.123456789012345 RUB за 10 EUR").waitFor();
  await page.getByRole("cell", { name: "6\u00a0100,00", exact: true }).waitFor();
  await page.getByRole("cell", { name: "2\u00a0900,00 ₽/ч, 3\u00a0000,00 ₽/ч", exact: true }).waitFor();
  await page.getByText("2 RUB/EUR · Соглашение", { exact: true }).waitFor();
  await page.getByRole("status", { name: "Поздние поправки" }).getByText("Закрытая версия 1 сохранится.", { exact: false }).waitFor();
  assert.equal(await button("Подтвердить поправки").isDisabled(), true);
  await label("Подтверждаю сумму расчёта").check();
  await button("Подтвердить поправки").click();
  // All of a version's documents open from «Все документы» with the same calls as before.
  await page.getByRole("region", { name: "Исходящие счета стенда" }).getByRole("button", { name: "Все документы" }).click();
  await button("Открыть черновик").click();
  await button("Открыть выпущенный оригинал").click();
  await button("Открыть подписанный оригинал").click();
  // The AEAT period adds a record or a file behind its buttons; no empty form stays on screen.
  assert.equal(await label("Тип записи").count(), 0);
  await button("Новая запись").click();
  await label("Тип записи").selectOption("submission");
  await label("Документ").selectOption("receipt");
  await label("Декларация").selectOption("declaration");
  await label("Версия пакета").selectOption("export-1");
  await label("Дата и время подачи (UTC)").fill("2026-11-30T12:00");
  await label("Канал").fill("AEAT");
  await label("Номер подтверждения").fill("REF");
  await button("Сохранить в архив AEAT").click();
  await page.getByText("Запись сохранена").waitFor();
  assert.deepEqual(calls, [
    ["close", { contractId: "itq", month: "2026-11", compensations: [], expectedVersion: 1, expectedDigest: "b".repeat(64) }],
    ["draft", { contractId: "itq", month: "2026-11", version: 1 }],
    ["file", { contractId: "itq", month: "2026-11", version: 1, revision: 1 }],
    ["file", { contractId: "itq", month: "2026-11", version: 1, revision: 3 }],
    ["archive", { id: "new-record-1", kind: "submission", periodId: "period", documentId: "receipt", declarationId: "declaration",
      packageId: "export-1", submittedAt: "2026-11-30T12:00:00.000Z", channel: "AEAT", reference: "REF" }],
  ]);
  const periodRows = page.getByRole("table", { name: "Записи периода" }).locator("tbody tr");
  await periodRows.filter({ hasText: "Квитанция о подаче" }).getByText(/· пакет версии 1$/).waitFor();
  await button("Добавить файл").click();
  await label("Файл AEAT").setInputFiles({ name: "notice.pdf", mimeType: "application/pdf", buffer: Buffer.from("abc") });
  await button("Сохранить файл").click();
  await periodRows.filter({ hasText: "notice.pdf" }).waitFor();
  await button("Новая запись").click();
  await label("Тип записи").selectOption("request");
  await label("Документ").selectOption("new-record-2");
  await label("Получен").fill("2026-12-01");
  await label("Срок ответа").fill("2026-11-30");
  await label("Номер запроса").fill("REQUEST");
  await button("Сохранить в архив AEAT").click();
  await page.getByText("Срок ответа предшествует получению требования.").waitFor();
  assert.equal(calls.length, 6);
  await label("Срок ответа").fill("2026-12-10");
  await button("Сохранить в архив AEAT").click();
  await periodRows.filter({ hasText: "Запрос налоговой" }).getByText("№ REQUEST · срок ответа 10.12.2026", { exact: true }).waitFor();
  assert.deepEqual(calls.slice(5), [
    ["archive", { id: "new-record-2", kind: "document", periodId: "period", name: "notice.pdf",
      contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null }],
    ["archive", { id: "new-record-3", kind: "request", periodId: "period", documentId: "new-record-2",
      receivedOn: "2026-12-01", dueOn: "2026-12-10", reference: "REQUEST" }],
  ]);
  // K3d-6b: a declaration of 130 is shown before it loads — what it fixes, the close it takes off, the findings; the load
  // carries the preview's token; «Отмена» loads nothing.
  await button("Новая запись").click();
  await label("Тип записи").selectOption("declaration");
  await label("Документ").selectOption("receipt");
  await label("Modelo").fill("130");
  await label("Версия формы").fill("2026");
  await label("Год подачи").fill("2027");
  await button("Сохранить в архив AEAT").click();
  const preview = page.getByRole("dialog", { name: "Загрузить декларацию Modelo 130 за 4T 2026" });
  await preview.waitFor();
  assert.deepEqual(await preview.getByRole("listitem").allInnerTexts(), ["Вычеты IRPF: строк 2 — 150,00 €", "Доход квартала (IRPF): строк 1 — 3 000,00 €",
    "Расчёт не закрыт: договор «Договор», декабрь 2026; счёт за этот месяц выйдет в открытом периоде."]);
  await preview.getByText("IV квартал 2026 закрыт без подачи 05.01.2027: подача 130 снимает эту часть закрытия. Состав тот же.").waitFor();
  if (process.env.UI_SCREENSHOTS) for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: `${process.env.UI_SCREENSHOTS}/archive-declaration-preview-${width}.png` });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await preview.getByRole("button", { name: "Отмена" }).click();
  await preview.waitFor({ state: "detached" });
  assert.equal(calls.filter(([kind]) => kind === "load").length, 0);
  await button("Сохранить в архив AEAT").click();
  await preview.getByRole("button", { name: "Загрузить декларацию" }).click();
  await page.getByText("Декларация загружена").waitFor();
  assert.deepEqual(calls.filter(([kind]) => kind === "preview" || kind === "load").map(([kind, input]) => [kind, input.id, input.model ?? input.confirmation]),
    [["preview", "new-record-4", "130"], ["preview", "new-record-4", "130"], ["load", "new-record-4", "t".repeat(64)]]);
  await page.addStyleTag({ content: `
    :root { color-scheme: light dark; background: Canvas; }
    @media (prefers-color-scheme: light) { :root { --card: #fff; } }
    @media (prefers-color-scheme: dark) { :root { --card: #121212; } }
  ` });
  const matrix = [
    { direct: false, project: "2\u00a0950,00", invoice: "60,00\u00a0€",
      headers: ["Проект", "Часы", "Ставка", "Сумма, ₽", "Сумма, €"], rate: "2\u00a0900,00 ₽/ч, 3\u00a0000,00 ₽/ч", hours: "1 ч" },
    { direct: true, project: "12\u00a0639", invoice: "12\u00a0639 JPY",
      headers: ["Проект", "Часы", "Ставка", "Сумма, JPY"], rate: "4\u00a0550 JPY/ч", hours: "2 ч 46 мин" },
  ];
  for (const { direct, project, invoice, headers, rate, hours } of matrix) {
    if (direct) await button("Сменить вид расчёта").click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        const close = page.getByRole("list", { name: "Закрытие месяца 2026-11" });
        const invoices = page.getByRole("region", { name: "Исходящие счета стенда" });
        const taxArchive = page.locator("section").filter({ has: page.getByRole("heading", { name: "Архив AEAT · 2026 / 4T", exact: true }) }).last();
        await close.locator("tbody td", { hasText: project }).first().waitFor();
        const table = close.getByRole("table", { name: "Расчёт за 2026-11" });
        assert.deepEqual(await table.locator("thead th").allTextContents(), headers);
        assert.deepEqual(await table.locator("tbody").first().locator("td").allTextContents(),
          ["Проект A Золотая запись долгосрочного сопровождения", hours, rate, project, ...direct ? [] : [""]]);
        await invoices.getByText(invoice, { exact: true }).first().waitFor();
        await close.getByText(direct ? "Расчёт в валюте договора, курс не нужен."
          : "ЦБ РФ на 30.11.2026: 980.123456789012345 RUB за 10 EUR", { exact: true }).waitFor();
        assert.equal(await page.getByText("Договорная надбавка", { exact: true }).count(), direct ? 0 : 1);
        assert.equal(await page.getByText(/Расчёт ITQ|Выставить счёт ITQ/).count(), 0);
        await invoices.getByRole("button", { name: direct ? "Выставить счёт" : "Приложить подписанный PDF" }).waitFor();
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("body *")]
          .filter(element => element.getBoundingClientRect().right > innerWidth + 0.5)
          .map(element => `${element.tagName}.${element.className}: ${element.textContent.slice(0, 40)}`).slice(0, 3)), [],
          `Выход за ширину · ${width}px · ${colorScheme}`);
        // Month close rules stay local: other tables wrap as before. (The AEAT period is one column now, no shared grid.)
        const shared = await taxArchive.evaluate(() => ({
          nowrap: [...document.querySelectorAll(".ledger-billing-table td")].filter(cell => !cell.closest(".ledger-month-close"))
            .some(cell => getComputedStyle(cell).whiteSpace === "nowrap"
              || [...cell.querySelectorAll("span")].some(span => getComputedStyle(span).whiteSpace === "nowrap")),
        }));
        assert.equal(shared.nowrap, false, "Запрет переноса вне закрытия месяца");
        if (process.env.UI_SCREENSHOTS) await page.screenshot({ fullPage: true,
          path: resolve(process.env.UI_SCREENSHOTS, `billing-screens-${direct ? "direct" : "rub"}-${width}-${colorScheme}.png`) });
        // BB at 1440 px with its sidebar and right context panel leaves the plugin about 545 px.
        for (const pane of width === 1440 ? [null, 545] : [null]) {
          await page.evaluate(limit => { document.querySelector("#root").style.maxWidth = limit ? `${limit}px` : ""; }, pane);
          const broken = await close.locator("table").evaluate(table => {
            const lines = (element, text) => {
              const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
              let joined = "";
              const nodes = [];
              while (walker.nextNode()) { nodes.push([walker.currentNode, joined.length]); joined += walker.currentNode.data; }
              const start = joined.indexOf(text);
              if (start < 0) return [`нет «${text}»`];
              const at = offset => { const [node, base] = nodes.findLast(([, base]) => base <= offset); return [node, offset - base]; };
              const range = document.createRange();
              range.setStart(...at(start));
              range.setEnd(...at(start + text.length - 1));
              range.setEnd(range.endContainer, range.endOffset + 1);
              return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top)));
            };
            const problems = [];
            for (const cell of [...table.querySelectorAll("th, td")].filter(cell => cell.getClientRects().length)) {
              const text = cell.textContent;
              const values = cell.matches(":last-child:not(:first-child)") && cell.closest("tbody, tfoot") ? [text]
                : [...text.matchAll(/\d[\d\u00a0]*(?:,\d+)?(?: (?:[A-Z]{3}|[₽€]))?(?:\/ч)?|\d+ (?:ч|мин|с)|[^\s×,]+/g)].map(match => match[0]);
              for (const value of values.filter(Boolean)) {
                const tops = lines(cell, value);
                if (Array.isArray(tops) || tops.size !== 1) problems.push(`${value}: ${Array.isArray(tops) ? tops[0] : tops.size} строк`);
              }
            }
            return problems;
          });
          assert.deepEqual(broken, [], `Разрыв значения в таблице расчёта · ${width}px · панель ${pane ?? "во всю ширину"} · ${colorScheme}`);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          if (process.env.UI_SCREENSHOTS && pane) await close.screenshot({
            path: resolve(process.env.UI_SCREENSHOTS, `month-close-table-${direct ? "direct" : "rub"}-${width}-pane${pane}-${colorScheme}.png`),
          });
          if (process.env.UI_SCREENSHOTS && width === 390) await close.screenshot({
            path: resolve(process.env.UI_SCREENSHOTS, `month-close-table-${direct ? "direct" : "rub"}-390-${colorScheme}.png`),
          });
        }
        await page.evaluate(() => { document.querySelector("#root").style.maxWidth = ""; });
        console.log(`PASS ${direct ? "без пересчёта" : "с пересчётом"} · ${width}px · ${colorScheme} · закрытие и счета`);
      }
    }
  }
  await button("Выставить счёт").click();
  await page.getByText("Канал выпуска по договору — Makosh Ledger", { exact: true }).waitFor();
  await label("Подтверждаю сумму расчёта").check();
  await button("Подтвердить поправки").click();
  await page.getByText("Месяц закрыт · версия 2", { exact: true }).waitFor();
  await button("Сменить вид расчёта").click();
  await button("Запретить открытие").click();
  const allDocuments = page.getByRole("region", { name: "Исходящие счета стенда" }).getByRole("button", { name: "Все документы" });
  if (await allDocuments.getAttribute("aria-expanded") !== "true") await allDocuments.click();
  await button("Открыть выпущенный оригинал").click();
  await page.getByText("Доступ к данным Ledger закрыт.").waitFor();
  assert.equal(await button("Открыть черновик").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await button("Отозвать доступ").click();
  await page.getByText("Доступ к данным Ledger закрыт.").first().waitFor();
  await archiveRegion.getByRole("table").waitFor({ state: "detached" });
  assert.equal(await button("Открыть подписанный оригинал").count(), 0);
  assert.equal(await page.getByText("6 100,00 RUB").count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS Chromium (1440px и 390px): курс, точная сумма, поздние поправки, пять счетов MacTower и побайтные загрузки, версия AEAT, загрузка оригинала, срок запроса, отзыв доступа.");
} finally {
  await browser.close();
  await archive.dispose();
}
