import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup } from "../server/fixture.ts";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const nodePaths = process.env.LEDGER_TEST_MODULES.split(":");

test("Chromium: пустое состояние, загрузка, фильтр, ошибки и скачивание через scoped RPC", { timeout: 20_000 }, async t => {
  const { rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const add = input => rpc("registry.add", { token, ...input });
  await add({ kind: "business", id: "business", name: "Synthetic company" });
  await add({ kind: "client", id: "client", businessId: "business", name: "Synthetic client" });
  await add({ kind: "contract", id: "employment", clientId: "client", reference: "T-1" });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "employment",
    contour: "employment", currency: "RUB", accountId: "synthetic-account" });

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
    alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://ledger.test/**", async route => {
    if (!route.request().url().endsWith("/rpc")) {
      await route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
      return;
    }
    const { method, input } = route.request().postDataJSON();
    try {
      await route.fulfill({ json: await rpc(method, { token, ...input }) });
    } catch (error) {
      await route.fulfill({ status: 400, json: { message: error.message } });
    }
  });
  await page.goto("https://ledger.test/employment");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByText("Документов пока нет.", { exact: true }).waitFor();
  await page.getByText("Добавить документ").click();
  await page.getByLabel("Трудовой договор").selectOption("employment");
  await page.getByLabel("Год документа").fill("2026");
  await page.getByLabel("Месяц документа").selectOption("10");
  const file = page.getByLabel("Оригинал документа");
  await file.setInputFiles({ name: "synthetic.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) });
  const upload = page.getByRole("button", { name: "Загрузить", exact: true });
  await upload.click();
  await page.getByRole("alert").getByText(/непустой файл/).waitFor();
  await file.setInputFiles({ name: "synthetic.pdf", mimeType: "application/pdf", buffer: Buffer.from("hello") });
  await upload.click();
  const download = page.getByRole("button", { name: "Скачать synthetic.pdf" });
  await download.waitFor();
  const received = page.waitForEvent("download");
  await download.click();
  assert.equal(await readFile(await (await received).path(), "utf8"), "hello");
  await page.getByLabel("Вид для фильтра").selectOption("taxCertificate");
  await page.getByText("По выбранным фильтрам документов нет.").waitFor();
  await page.getByLabel("Трудовой договор").selectOption("employment");
  await page.getByLabel("Вид документа").selectOption("taxCertificate");
  assert.equal(await page.getByLabel("Месяц документа").count(), 0);
  await page.getByLabel("Год документа").fill("2025");
  const annualFile = "synthetic-" + "certificate".repeat(12) + ".pdf";
  await file.setInputFiles({ name: annualFile, mimeType: "application/pdf", buffer: Buffer.from("world") });
  await upload.click();
  const certificate = page.getByRole("button", { name: `Скачать ${annualFile}` });
  await certificate.waitFor();
  await page.getByLabel("Год для фильтра").fill("2026");
  await page.getByText("По выбранным фильтрам документов нет.").waitFor();
  await page.getByLabel("Год для фильтра").fill("");
  await page.getByLabel("Вид для фильтра").selectOption("");
  await download.waitFor();
  await certificate.waitFor();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.LEDGER_EMPLOYMENT_SCREENSHOTS) {
      await page.screenshot({ path: resolve(process.env.LEDGER_EMPLOYMENT_SCREENSHOTS, `employment-${width}.png`), fullPage: true });
    }
  }
  assert.equal((await post("/owner/revoke", token)).status, 204);
  await download.click();
  await page.getByRole("alert").waitFor();
  await page.getByLabel("Вид для фильтра").selectOption("payslip");
  await page.getByRole("button", { name: "Повторить загрузку списка" }).waitFor();
  assert.deepEqual(errors, []);
});
