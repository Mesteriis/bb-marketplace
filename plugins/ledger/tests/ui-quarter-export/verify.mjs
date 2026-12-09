import "../support/no-network.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { createQuarterExport } from "../../src/adapters/bb/export/service.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { migrateTaxArchive } from "../../src/adapters/bb/tax-archive/migration.ts";
import { createTaxArchiveStore } from "../../src/adapters/bb/tax-archive/store.ts";
import { createImporter } from "../../src/adapters/bb/import.ts";

assert.ok(existsSync(new URL("../../src/ui/quarter-export/index.tsx", import.meta.url)), "Отсутствует экран квартального пакета");
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [new URL("./stand.mjs", import.meta.url).pathname],
  bundle: true, write: false, outdir: "out", platform: "browser",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const owner = { id: "owner", role: "owner" };
const scope = { projectId: "autoname", taxpayerId: "taxpayer", year: 2026, quarter: 4 };
const request = id => ({ ...scope, id, accounts: ["bank"], questions: ["Проверить оригинал документа."] });
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const db = bb.storage.database();
const expenses = openExpenseStore(db);
createImporter(db, ".");
migrateTaxArchive(db);
const service = createQuarterExport(db, {
  expenses, billing: {
    readExpected: () => [],
    readIssued: () => [{
      id: "itq-nov", projectId: scope.projectId, number: "6", client: "Учебный клиент",
      documentOn: "2026-12-01", operationOn: "2026-12-01", currency: "EUR", minor: "10000",
      taxableBaseMinor: null, vatMinor: null, tax: null, contractRate: null, originals: [],
    }],
  },
  taxArchive: createTaxArchiveStore(db), reconciliation: createReconciliation(db),
}, input => input.projectId === scope.projectId && input.taxpayerId === scope.taxpayerId);
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  const issued = [];
  const downloaded = [];
  let rejectIssue = true;
  let rejectDownload = true;
  page.on("pageerror", error => errors.push(error.message));
  const old = service.issue(owner, request("quarter-old"));
  const foreignRequest = { ...request("quarter-foreign"), taxpayerId: "foreign-taxpayer" };
  assert.throws(() => service.issue(owner, foreignRequest), { code: "invalid" });
  assert.equal(service.read(owner, foreignRequest.id), null);
  expenses.save({ projectId: scope.projectId, id: "gestor", supplier: "Учебная gestoría", category: "accountant",
    date: "2026-12-01", minor: "12500", currency: "EUR", basis: "Консультация" });
  await page.exposeFunction("quarterList", () => service.list(owner, scope));
  await page.exposeFunction("quarterIssue", input => {
    issued.push(input);
    if (rejectIssue) {
      rejectIssue = false;
      throw new Error("Сбой выпуска.");
    }
    return service.issue(owner, input);
  });
  await page.exposeFunction("quarterDownload", input => {
    downloaded.push(input);
    if (rejectDownload) {
      rejectDownload = false;
      throw new Error("Сбой скачивания.");
    }
    return [...service.read(owner, input.id)[input.format]];
  });
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const shown = name => page.getByText(name, { exact: true }).filter({ visible: true }).waitFor();
  const version = name => page.getByRole("group", { name, exact: true });
  await shown("Загрузка…");
  await button("Данные").click();
  await shown("Отчётность · IV квартал 2026");
  await shown("Сверка ожидает подтверждения.");
  // Readiness is the kit steps of the month close: invoices, materials, issue; each step shows its table.
  const steps = page.getByRole("list", { name: "Готовность пакета" });
  await steps.waitFor();
  const invoice = page.getByRole("table", { name: "Счета квартала" }).locator("tbody tr").filter({ hasText: "Счёт ITQ за ноябрь" });
  const bank = page.getByRole("table", { name: "Материалы квартала" }).locator("tbody tr").filter({ hasText: "Выписка и компенсация" });
  assert.equal(await invoice.count(), 1, "В составе пакета должна быть запись счёта ITQ");
  await invoice.getByText("Работы по двум проектам", { exact: true }).waitFor();
  await invoice.getByText("Ожидается", { exact: true }).waitFor();
  await bank.getByText("Октябрьский платёж и ноябрьский чек", { exact: true }).waitFor();
  await bank.getByText("Ожидаются", { exact: true }).waitFor();
  const assemble = button("Собрать пакет");
  assert.equal(await assemble.isDisabled(), true, "Ожидающий счёт должен блокировать выпуск");
  assert.equal(await button("Подтвердить выпуск").count(), 0);
  assert.equal(await version("Версия 1").getByRole("button", { name: "Скачать ZIP" }).isEnabled(), true);
  await button("Счёт выставлен").click();
  await invoice.getByText("Выставлен", { exact: true }).waitFor();
  await assemble.click();
  await button("Подтвердить выпуск").waitFor();
  await page.getByText("Счёт ожидается", { exact: true }).evaluate(control => control.click());
  await button("Подтвердить выпуск").waitFor({ state: "hidden" });
  await invoice.getByText("Ожидается", { exact: true }).waitFor();
  assert.equal(await assemble.isDisabled(), true);
  assert.deepEqual(issued, []);
  await button("Счёт выставлен").click();
  assert.equal(await button("Подтвердить выпуск").count(), 0);
  await button("Выписка проверена").click();
  await bank.getByText("Проверены", { exact: true }).waitFor();
  assert.equal(await bank.getByText("Ожидаются", { exact: true }).count(), 0);
  await shown("Проверить оригинал документа.");
  await button("Собрать пакет").click();
  await page.keyboard.press("Escape");
  assert.deepEqual(issued, []);
  assert.equal(await button("Собрать пакет").evaluate(node => node === document.activeElement), true);
  await button("Собрать пакет").click();
  await button("Подтвердить выпуск").click();
  await shown("Сбой выпуска.");
  assert.equal(service.list(owner, scope).length, 1);
  await button("Подтвердить выпуск").click();
  await version("Версия 2").waitFor();
  const confirmed = { ...request("quarter-new"), expenseTax: [] };
  assert.deepEqual(issued, [confirmed, confirmed]);
  for (const format of ["xlsx", "zip"]) {
    assert.notDeepEqual(service.read(owner, old.id)[format], service.read(owner, "quarter-new")[format]);
  }
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  const download = (name, format) => version(name).getByRole("button", { name: "Скачать " + format, exact: true });
  await download("Версия 1", "ZIP").click();
  await shown("Сбой скачивания.");
  for (const [label, id, format] of [["Версия 1", old.id, "zip"], ["Версия 2", "quarter-new", "xlsx"], ["Версия 2", "quarter-new", "zip"]]) {
    const pending = page.waitForEvent("download");
    await download(label, format.toUpperCase()).click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), id + "." + format);
    assert.deepEqual(await readFile(await file.path()), service.read(owner, id)[format]);
  }
  assert.deepEqual(downloaded, [
    { id: "quarter-old", format: "zip" }, { id: "quarter-old", format: "zip" },
    { id: "quarter-new", format: "xlsx" }, { id: "quarter-new", format: "zip" },
  ]);
  await button("Другой запрос").click();
  assert.equal(await button("Собрать пакет").isEnabled(), true);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, String(width));
    if (process.env.QUARTER_SCREENSHOTS) {
      await page.screenshot({ path: resolve(process.env.QUARTER_SCREENSHOTS, `quarter-${width}.png`), fullPage: true });
    }
  }
  await button("Ошибка истории").click();
  await shown("История недоступна.");
  await button("Отзыв доступа").click();
  await shown("Доступ к данным Ledger закрыт.");
  assert.equal(await page.getByRole("button", { name: /Скачать|Собрать/ }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("PASS: пакет чужого плательщика отклонён и не сохранён; ожидающий счёт блокирует выпуск; выставленный счёт разрешает выпуск; смена статуса закрывает подтверждение без вызова выпуска; статусы выписки, ошибки, точные XLSX/ZIP, отказ доступа и 1440/390 px.");
} finally {
  await browser.close();
  await harness.lifecycle.dispose();
}
