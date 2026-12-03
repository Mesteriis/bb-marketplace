import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setup } from "../server/fixture.ts";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const nodePaths = process.env.LEDGER_TEST_MODULES.split(":");
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
  alias: {
    react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom"),
    zod: fileURLToPath(new URL("../../node_modules/zod", import.meta.url)),
  },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
const pdf = Buffer.from("%PDF-1.4\n%test\n");
const browser = await chromium.launch({ executablePath: process.env.CHROME });

async function verify(width, colorScheme) {
  const cleanup = [];
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const { rpc, unlock } = await setup({ after: callback => cleanup.push(callback) });
    const token = await unlock();
    const calls = [];
    const call = (method, input) => rpc(method, { token, ...input });
    await call("registry.add", { kind: "business", id: "fixture", name: "Проверочный реестр" });
    for (const [id, contour] of [["worker", "employment"], ["business", "autonomo"], ["unset", null]]) {
      await call("registry.add", { kind: "client", id, businessId: "fixture", name: id });
      await call("registry.add", { kind: "contract", id: id + "-contract", clientId: id, reference: "Договор" });
      if (contour) await call("registry.setSettlement", {
        clientId: id, contractId: id + "-contract", contour, accountId: id + "-bank", currency: "EUR",
      });
    }
    await page.exposeFunction("ledgerRpc", async (method, input) => {
      calls.push([method, input]);
      try {
        return { value: await call(method, input) };
      } catch (error) {
        return { error: error.code ?? "operation_failed" };
      }
    });
    await page.route("https://ledger.test/", route => route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><div id="root"></div></html>',
    }));
    await page.goto("https://ledger.test/");
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: js });

    const button = name => page.getByRole("button", { name, exact: true });
    const context = page.getByLabel("Контекст стенда");
    const title = page.getByLabel("Название");
    const date = page.getByLabel("Дата", { exact: true });
    const counterparty = page.getByLabel("Контрагент");
    const note = page.getByLabel("Заметка");
    const file = page.getByLabel("Файл", { exact: true });
    const search = page.getByLabel("Поиск документов");
    const entry = page.getByText("Письмо из Gestoría", { exact: true });
    const save = button("Сохранить документ");
    const upload = button("Загрузить документ");
    const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

    await context.selectOption("worker");
    await page.getByText("Архив относится к деятельности autónomo.").waitFor();
    assert.equal(await upload.count(), 0);
    await context.selectOption("unset");
    await page.getByText("Сначала настройте расчётный контур договора.").waitFor();
    await context.selectOption("business");
    await upload.waitFor();
    await context.selectOption("");
    await page.getByText("Документы не найдены.").waitFor();
    await upload.click();

    const form = page.getByRole("form", { name: "Загрузка документа" });
    await form.waitFor();
    await upload.focus();
    for (const field of [title, page.getByLabel("Тип", { exact: true }), date, counterparty, note, file, save, button("Отмена")]) {
      await page.keyboard.press("Tab");
      if (field === counterparty) {
        // Chromium tabs through the date segments before leaving the field.
        for (let segment = 0; segment < 3 && await date.evaluate(node => node === document.activeElement); segment++) {
          await page.keyboard.press("Tab");
        }
      }
      assert.ok(await field.evaluate(node => {
        const style = getComputedStyle(node);
        return node === document.activeElement && node.matches(":focus-visible") &&
          style.outlineStyle === "solid" && Number.parseFloat(style.outlineWidth) >= 2 && style.outlineOffset !== "0px";
      }), `Видимый фокус: ${await field.getAttribute("name") ?? await field.textContent()}`);
    }

    await date.fill("2026-10-26");
    await counterparty.fill("Бухгалтерия");
    await note.fill("Напомнить в ноябре");
    await title.fill("   ");
    await file.setInputFiles({ name: "Письмо 1.pdf", mimeType: "application/pdf", buffer: pdf });
    await save.click();
    await form.getByText("Проверьте название и дату документа.").waitFor();
    await title.fill("Письмо из Gestoría");
    await page.getByLabel("Тип", { exact: true }).selectOption("letter");
    await file.setInputFiles({ name: "Большой.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(5242881) });
    await save.click();
    await form.getByText("Файл должен быть не больше 5 МиБ.").waitFor();
    await file.setInputFiles({ name: "Подмена.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ") });
    await save.click();
    const alert = form.getByText("Поддерживаются файлы PDF, JPEG, PNG, WebP и DOCX.");
    await alert.waitFor();
    assert.ok((await file.getAttribute("aria-describedby")).split(" ").includes(await alert.getAttribute("id")));
    assert.equal(await title.inputValue(), "Письмо из Gestoría");
    assert.equal(await counterparty.inputValue(), "Бухгалтерия");
    assert.equal(await date.inputValue(), "26.10.2026");
    assert.equal(await note.inputValue(), "Напомнить в ноябре");
    assert.equal(await page.getByLabel("Тип", { exact: true }).inputValue(), "letter");
    await fits();
    if (process.env.LEDGER_DOCUMENTS_CAPTURE) {
      await page.screenshot({ fullPage: true, path: resolve(process.env.LEDGER_DOCUMENTS_CAPTURE, `form-${width}-${colorScheme}.png`) });
    }

    await file.setInputFiles({ name: "Письмо 1.pdf", mimeType: "application/pdf", buffer: pdf });
    await save.click();
    await entry.waitFor();
    assert.equal(calls.findLast(([method]) => method === "documents.add")[1].id, "pismo-iz-gestor-a");
    await search.fill("ЧУЖОЙ");
    await page.getByText("Документы не найдены.").waitFor();
    await search.fill("БУХГАЛТЕР");
    await entry.waitFor();
    // The same list request as before: the query and the closed flag; the type filter asks nothing.
    assert.deepEqual(calls.findLast(([method]) => method === "documents.list")[1], { query: "БУХГАЛТЕР", includeClosed: false });

    const download = page.waitForEvent("download");
    await button("Открыть документ «Письмо из Gestoría»").click();
    const saved = await download;
    assert.equal(saved.suggestedFilename(), "Письмо 1.pdf");
    assert.deepEqual(await readFile(await saved.path()), pdf);
    await button("Убрать из списка").click();
    await page.getByRole("group", { name: "Подтверждение" }).waitFor();
    await button("Отмена").click();
    await entry.waitFor();
    await button("Убрать из списка").click();
    await button("Подтвердить").click();
    assert.deepEqual(calls.findLast(([method]) => method === "documents.close")[1], { id: "pismo-iz-gestor-a" });
    await page.getByText("Документы не найдены.").waitFor();
    await page.getByLabel("Показывать убранные").check();
    await entry.waitFor();
    // The table row: date, title with the «Убран» mark, type and counterparty.
    const row = page.getByRole("table", { name: "Документы" }).locator("tbody tr").first();
    assert.deepEqual(await row.locator("td").evaluateAll(cells => cells.slice(0, 4).map(cell => cell.innerText.replace(/\s+/g, " ").trim())),
      ["26.10.2026", "Письмо из Gestoría Убран Напомнить в ноябре", "Письмо", "Бухгалтерия"]);
    // The type filter keeps only letters; another type finds nothing.
    await page.getByLabel("Тип документов").selectOption("contract");
    await page.getByText("Документов этого типа нет.", { exact: true }).waitFor();
    await page.getByLabel("Тип документов").selectOption("letter");
    await entry.waitFor();
    assert.equal(await button("Убрать из списка").count(), 0);
    await fits();
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}px / ${colorScheme}: контекст, Tab, фокус, ошибки файла, поиск, скачивание, скрытие.`);
  } finally {
    await page.close();
    for (const callback of cleanup) await callback();
  }
}

try {
  for (const width of [1440, 390]) {
    for (const colorScheme of ["light", "dark"]) await verify(width, colorScheme);
  }
} finally {
  await browser.close();
}
