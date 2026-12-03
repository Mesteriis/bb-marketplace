import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { quarterFixture } from "../server/quarter-fixture.ts";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = resolve(process.env.UI_NODE_MODULES);

test("панели читают реальные RPC, скачивают оригиналы и снимают данные при смене контекста", { timeout: 20_000 }, async t => {
  const { close, attach, rpc, post, token, pdf } = await quarterFixture(t);
  // Month close needs an autonomo contract with a conversion rule and confirmed terms since 1cb2c485.
  const itq = { kind: "contract", id: "itq", clientId: "customer", reference: "ITQ", importedArchive: "test-archive" };
  await rpc("registry.update", { token, expected: itq,
    record: { ...itq, conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Учебный договор" } } });
  await rpc("registry.setSettlement", { token, clientId: "customer", contractId: "itq", contour: "autonomo",
    currency: "EUR", accountId: "test-bank" });
  await rpc("registry.add", { token, kind: "contractVersion", id: "itq-v1", contractId: "itq", version: 1,
    startsOn: "2026-01-01", source: "Учебный договор" });
  await rpc("registry.add", { token, kind: "project", id: "test-project", clientId: "customer", name: "Synthetic project" });
  await rpc("registry.add", { token, kind: "rate", id: "itq-november", projectId: "test-project", contractId: "itq",
    minor: "290000", currency: "RUB", unit: "hour", source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null });
  close("2026-11", 1);
  await rpc("taxArchive.add", { token, kind: "period", id: "test-period", taxpayerId: "test-tax", year: 2026, code: "4T" });
  await rpc("taxArchive.add", { token, kind: "document", id: "test-document", periodId: "test-period",
    name: "aeat.pdf", contentType: "application/pdf", issuedOn: null, contentBase64: pdf.toString("base64") });

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./stand.mjs", import.meta.url))],
    bundle: true, write: false, outdir: "out", platform: "browser",
    alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const calls = [];
  await page.route("https://ledger.test/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/") {
      return route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
    }
    if (url.pathname !== "/rpc") {
      const action = url.pathname.split("/").at(-1);
      const response = await post(`/owner/${action}`, route.request().headers().authorization.slice(7));
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    }
    const { method, input } = route.request().postDataJSON();
    calls.push(method);
    try {
      return await route.fulfill({ json: await rpc(method, input) });
    } catch (error) {
      return route.fulfill({ status: 400, json: { code: error.code, message: error.message } });
    }
  });
  await page.goto("https://ledger.test/");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const shown = name => page.getByText(name, { exact: true }).waitFor();
  await button("Войти").click();
  await shown("Ожидается");
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  const invoices = page.getByRole("region", { name: "Счета за год" });
  await invoices.getByRole("table", { name: "Счета за 2026 год" }).waitFor();
  await page.getByRole("heading", { name: "Архив AEAT · 2026 / 4T" }).waitFor();
  await page.getByRole("heading", { name: "Версии прогноза" }).waitFor();
  for (const method of ["billing.preview", "billing.documents", "taxArchive.list", "taxPlanning.forecasts"]) {
    assert.ok(calls.includes(method), method);
  }
  async function download(control, name, bytes) {
    const pending = page.waitForEvent("download");
    await (typeof control === "string" ? button(control) : control).click();
    const file = await pending;
    assert.equal(file.suggestedFilename(), name);
    assert.deepEqual(await readFile(await file.path()), bytes);
  }
  await download(page.getByRole("table", { name: "Записи периода" }).getByRole("button", { name: /^Открыть файл: / }).first(), "aeat.pdf", pdf);
  await attach("2026-11", 1, "2026-12-01");
  await button("Выйти").click();
  await invoices.waitFor({ state: "hidden" });
  await button("Войти").click();
  await invoices.getByRole("cell", { name: "Выставлен", exact: true }).waitFor();
  // The row's «Открыть» opens the issued original when there is no signed one.
  const pending = page.waitForEvent("download");
  await invoices.getByRole("button", { name: /^Открыть: Ноябрь 2026, Ledger/ }).click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), "original.pdf");
  assert.deepEqual(await readFile(await file.path()), pdf);
  await button("Собрать пакет").click();
  await button("Подтвердить выпуск").click();
  await page.getByRole("group", { name: "Версия 1" }).waitFor();
  const saved = await rpc("export.readQuarter", { token, id: "quarter-first", format: "zip" });
  await download("Скачать ZIP", "gestoria-2026-Q4-v1.zip", Buffer.from(saved.contentBase64, "base64"));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, String(width));
  }
  await button("Сменить проект").click();
  await shown("За этот квартал пока нет выпущенных пакетов.");
  assert.equal(await button("Скачать ZIP").count(), 0);
  assert.deepEqual(errors, []);
});
