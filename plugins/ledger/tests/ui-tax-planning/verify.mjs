import "../support/no-network.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
assert.ok(existsSync(new URL("../../src/ui/tax-planning/index.ts", import.meta.url)), "Экран налогового планирования отсутствует");
const { createFakePluginHost } = await import("@get-bb/plugin-sdk/testing");
const { registerTaxArchiveRoutes } = await import("../../src/adapters/bb/tax-archive/routes.ts");
const { registerTaxPlanningRoutes } = await import("../../src/adapters/bb/tax-planning/routes.ts");
const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./stand.mjs", import.meta.url))],
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
  bundle: true, write: false, outdir: ".", platform: "browser",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const owner = { id: "owner", role: "owner" };
registerTaxArchiveRoutes(bb, () => owner);
registerTaxPlanningRoutes(bb, {
  resolveActor: () => owner, bank: { unmatched: () => [] }, today: () => "2026-10-12",
  financials: { read: ({ rule, on }) => ({
    source: "Проверочный реестр",
    data: {
      entries: on.startsWith("2026") ? [{ side: "output", recognizedOn: "2026-07-14", vatMinor: "16800" }] : [],
      incomeMinor: "100000", expensesMinor: "20000", withholdingYtdMinor: "0",
      previousNetIncomeMinor: "1300000", priorAdvanceBeforeReductionMinor: "0",
    },
    gaps: rule === "irpf-direct" && on.startsWith("2027") ? ["Расходы ещё не классифицированы"] : [],
  }) },
});
const call = (method, input) => harness.behavior.callRpc("taxPlanning." + method, input);
const archive = input => harness.behavior.callRpc("taxArchive.add", input);
const taxpayerId = "autoname";
const query = { taxpayerId };
const profile = { taxpayerId, startsOn: "2026-01-01", endsBefore: null };
const verification = { checkedOn: "2026-01-05", gestor: "Gestoría de prueba", reference: "Documento 036" };
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  await call("saveProfile", { ...profile, id: "iva", regime: { territory: "common", rule: "vat-general", cadence: "quarterly" }, verification });
  await call("saveProfile", { ...profile, id: "direct", regime: { territory: "common", rule: "irpf-direct", method: "normal", activity: "business" }, verification: null });
  await archive({ kind: "period", id: "p", taxpayerId, year: 2026, code: "3T" });
  await archive({ kind: "document", id: "doc", periodId: "p", name: "test.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" });
  await archive({ kind: "declaration", id: "decl", periodId: "p", model: "303", formVersion: "2026", documentId: "doc", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await archive({ kind: "payment", id: "payment", periodId: "p", declarationId: "decl", documentId: "doc", paidOn: "2026-10-15", minor: "15000", reference: "Recibo" });
  const errors = [];
  let refusePreview = false;
  async function open(width, readOnly = false) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("http://ledger.test/**", route => route.fulfill({
      contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><body style="margin:0;padding:16px;background:#f6f4f8;font:15px/1.5 system-ui,sans-serif"><div id="root"></div></body></html>',
    }));
    await page.goto("http://ledger.test/" + (readOnly ? "?readonly" : ""));
    await page.exposeFunction("planning", (method, input) => {
      if (refusePreview && method === "preview") throw new Error("Прогноз временно недоступен");
      return call(method, input);
    });
    await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
    await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
    try {
      await page.getByLabel("Подтверждённый профиль", { exact: true }).waitFor();
    } catch (error) {
      throw new Error(`Экран не загрузился: ${await page.locator("body").innerText()} ${errors.join(" | ")}`, { cause: error });
    }
    return page;
  }
  const page = await open(1440);
  const label = name => page.getByLabel(name, { exact: true });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const shown = text => page.getByText(text, { exact: true }).first().waitFor();
  // Deadlines and data gaps sit in the "Налоговый расчёт" disclosure, collapsed by default since the
  // disclosure screens landed; open it as the user would before reading them.
  const openForecast = async () => {
    const disclosure = page.locator("details.ledger-disclosure").filter({
      has: page.locator("summary", { hasText: "Налоговый расчёт" }),
    });
    if (!await disclosure.evaluate(node => node.open)) await disclosure.locator("summary").click();
  };
  // The summary is a kit Metrics card: a label over its value; sums carry a no-break space before the sign.
  const nb = text => text.replace(/ €/g, "\u00a0€");
  const metricIn = (target, label) => target.getByRole("region", { name: "Сводка прогноза" }).locator(".ledger-metric")
    .filter({ has: target.locator("dt", { hasText: label }) }).locator("dd").first();
  const metric = async (label, expected) => {
    await page.waitForFunction(([name, value]) => [...document.querySelectorAll(".ledger-metric")]
      .some(item => item.querySelector("dt")?.textContent === name && item.querySelector("dd")?.textContent === value), [label, nb(expected)]);
  };
  assert.deepEqual(await label("Подтверждённый профиль").locator("option").evaluateAll(items => items.map(item => item.value)), ["", "iva"]);
  await label("Подтверждённый профиль").selectOption("iva");
  await label("Период").selectOption("2026-09-30");
  await click("Рассчитать");
  await metric("Оценка ядра", "168,00 €");
  await metric("Фактическая оплата", "Нет данных");
  // The forecast chart is the overview's kit bar chart: its text table lists forecast, reserve and payment.
  const chart = page.getByRole("figure", { name: "Расчёт, резерв и оплата" });
  assert.deepEqual(await chart.locator("table thead th").allTextContents(), ["Период", "Расчёт", "Резерв", "Фактическая оплата"]);
  assert.deepEqual((await chart.locator("table tbody tr").first().locator("td").allTextContents()), [nb("168,00 €"), nb("168,00 €"), "Нет данных"]);
  await label("Ручной резерв, €").fill("140,00");
  await label("Основание резерва").fill("Задокументированное решение");
  await click("Сохранить версию");
  const [version] = (await call("forecasts", query)).items;
  assert.equal(version.result.estimate.amountMinor, "16800");
  assert.deepEqual(version.correction, { amountMinor: "14000", reason: "Задокументированное решение" });
  assert.equal(version.reserveMinor, "14000");
  await metric("Резерв", "140,00 €");
  await click("Сверить оплату");
  await metric("Фактическая оплата", "150,00 €");
  await shown(nb("−18,00 €"));
  await openForecast();
  await shown("Опубликовано AEAT");
  await page.getByText("2026-10-20", { exact: true }).first().waitFor();

  // Profile confirmation and scenarios fold away as kit disclosures.
  await page.locator("summary", { hasText: "Подтверждение gestoría" }).click();
  await label("Профиль для подтверждения").selectOption("direct");
  await label("Дата подтверждения").fill("2026-01-05");
  await label("Gestoría").fill("Gestoría de prueba");
  await label("Основание подтверждения").fill("Documento 036");
  await click("Сохранить подтверждение");
  const direct = (await call("profiles", query)).find(item => item.id === "direct");
  assert.deepEqual(direct.verification, verification);
  await label("Подтверждённый профиль").selectOption("direct");
  await label("Период").selectOption("2026-03-31");

  await page.locator("summary", { hasText: "Новый сценарий доходов и расходов" }).click();
  await label("Описание сценария").fill("Новые заказы и подряд");
  await label("Изменение доходов, €").fill("250,00");
  await label("Изменение расходов, €").fill("100,001");
  await click("Сохранить сценарий");
  await page.getByRole("alert").waitFor();
  assert.deepEqual(await call("scenarios", query), []);
  await label("Изменение расходов, €").fill("100,00");
  await click("Сохранить сценарий");
  await page.getByRole("status").filter({ hasText: "Сценарий сохранён" }).waitFor();
  const [scenario] = await call("scenarios", query);
  assert.equal(scenario.incomeDeltaMinor, "25000");
  assert.equal(scenario.expenseDeltaMinor, "10000");
  await label("Сценарий").selectOption(scenario.id);
  await click("Рассчитать");
  await metric("Оценка ядра", "190,00 €");

  await label("Период").selectOption("2027-03-31");
  await label("Сценарий").selectOption("");
  await click("Рассчитать");
  await openForecast();
  await shown("Расходы ещё не классифицированы");
  await metric("Оценка ядра", "Нет данных");
  await shown("Нормативный срок");
  refusePreview = true;
  await click("Рассчитать");
  await page.getByRole("alert").waitFor();
  await shown("Прогноз временно недоступен");
  refusePreview = false;
  await page.getByRole("button", { name: /^30\.09\.2026 · / }).click();
  await metric("Резерв", "140,00 €");
  await page.waitForFunction(() => document.activeElement?.textContent?.startsWith("Версия прогноза"));

  const mobile = await open(390, true);
  await mobile.getByText("Только просмотр", { exact: true }).waitFor();
  await mobile.getByRole("button", { name: /^Открыть прогноз: / }).first().click();
  await mobile.waitForFunction(value => [...document.querySelectorAll(".ledger-metric dd")].some(node => node.textContent === value), nb("168,00 €"));
  assert.equal(await mobile.getByRole("button", { name: "Сохранить версию" }).count(), 0);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1440);
  assert.deepEqual(errors, []);
  if (process.env.TAX_UI_SCREENSHOTS) {
    await page.screenshot({ path: resolve(process.env.TAX_UI_SCREENSHOTS, "tax-1440.png"), fullPage: true });
    await mobile.screenshot({ path: resolve(process.env.TAX_UI_SCREENSHOTS, "tax-390.png"), fullPage: true });
  }
  console.log("OK: Chromium 1440/390, профиль gestoría, IRPF-сценарий, валидация суммы, версии, резерв, оплата, сроки, пробелы, ошибки и режим просмотра.");
} finally {
  await browser.close();
  await harness.lifecycle.dispose();
}
