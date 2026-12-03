import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = resolve(process.env.LEDGER_TEST_MODULES);
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  bundle: true, jsx: "automatic", write: false, outdir: "out",
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "UTC" });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const shown = name => page.getByText(name, { exact: true }).filter({ visible: true }).waitFor();
  const calls = () => page.evaluate(() => window.importTestCalls);
  const preview = button("Просмотреть перенос");
  const apply = button("Подтвердить перенос");

  // The old overview screen is gone (the app's «Обзор» is ui/overview); the import screens remain.
  const main = page.getByRole("main");
  await main.getByRole("heading", { name: "Перенос MacTower", exact: true }).waitFor();

  assert.equal(await apply.isDisabled(), true);
  const jira = page.getByLabel("Экземпляр Jira для old-jira", { exact: true });
  await jira.fill("invalid/url");
  assert.equal(await preview.isDisabled(), true);
  await jira.fill("new-jira");
  await button("conflict").click();
  await preview.click();
  await shown("В партии есть конфликт. Импорт приостановлен.");
  assert.equal(await apply.isDisabled(), true);
  assert.deepEqual((await calls()).filter(([name]) => name === "preview"), [["preview", {
    sourceId: "test-source", revision: "1", mapping: { archive: "test-archive", connections: { "old-jira": "new-jira" } },
  }]]);

  await button("ok").click();
  await preview.click();
  await page.getByRole("button", { name: "Подтвердить перенос", exact: true }).waitFor();
  assert.equal(await apply.isEnabled(), true);
  await shown("Время · old-jira");
  const content = (await page.getByRole("main").innerText()).replace(/[\u00a0\u202f]/g, " ");
  assert.match(content, /9 007 199 254 740 993,12/);
  assert.match(content, /1 ч 1 мин 1 с/);
  assert.match(content, /Пропущено\s+5/);
  await button("Новая версия").click();
  await shown("Предпросмотр устарел. Создайте новый предпросмотр.");
  assert.equal(await apply.isDisabled(), true);
  await jira.fill("newer-jira");
  await preview.click();
  await jira.fill("test-jira");
  assert.equal(await apply.isDisabled(), true);

  await preview.click();
  await button("stale").click();
  await apply.click();
  await shown("Предпросмотр устарел. Создайте новый предпросмотр.");
  assert.equal(await apply.isDisabled(), true);
  assert.deepEqual((await calls()).filter(([name]) => name === "apply"), [
    ["apply", { sourceId: "test-source", revision: "2", token: "a".repeat(64) }],
  ]);

  await button("error").click();
  await preview.click();
  await shown("Не удалось выполнить операцию импорта.");
  assert.equal(await apply.isDisabled(), true);
  assert.doesNotMatch(await page.getByRole("main").innerText(), /secret/);
  await button("ok").click();
  await preview.click();
  await apply.click();
  await shown("Перенос подтверждён.");
  assert.equal(await apply.isDisabled(), true);
  assert.equal((await calls()).filter(([name]) => name === "apply").length, 2);

  await button("delayed").click();
  await preview.click();
  await shown("Готовится предпросмотр…");
  assert.equal(await jira.isDisabled(), true);
  assert.equal(await apply.isDisabled(), true);
  await button("Новая версия").click();
  await button("Завершить предпросмотр").click();
  await shown("Предпросмотр устарел. Создайте новый предпросмотр.");
  assert.equal(await apply.isDisabled(), true);
  assert.equal((await calls()).filter(([name]) => name === "apply").length, 2);

  await button("history").click();
  await page.getByRole("heading", { name: "Журнал импорта" }).waitFor();
  assert.equal(await page.locator("time").getAttribute("datetime"), "2030-02-01T10:00:00.000Z");
  await page.setViewportSize({ width: 360, height: 800 });
  for (const route of ["history", "migration"]) {
    await button(route).click();
    assert.equal(await page.getByRole("main").evaluate(el => el.scrollWidth <= el.clientWidth), true, route);
  }
  await button("history").click();
  await button("Статус: empty").click();
  await shown("Подтверждённых партий пока нет.");
  await button("Статус: forbidden").click();
  await shown("Недостаточно прав.");
  assert.deepEqual(errors, []);
  console.log("Chromium: состояния, предпросмотр, подтверждение, журнал и ширина 360 px — PASS");
} finally {
  await browser.close();
}
