import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTaxArchiveRoutes } from "../../src/adapters/bb/tax-archive/routes.ts";
import { registerTaxPlanningRoutes } from "../../src/adapters/bb/tax-planning/routes.ts";

const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));

async function bundleFor(contents) {
  return build({
    stdin: {
      contents: contents + '\nimport "../../src/ui/theme/theme.css";',
      resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    },
    alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
    bundle: true, write: false, outdir: ".", platform: "browser",
  });
}

test("Налоговые графики следуют прогнозу, сверке и токенам открытого экрана", async t => {
  const bundle = await bundleFor('import "../ui-tax-planning/stand.mjs";');
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const owner = { id: "owner", role: "owner" };
  registerTaxArchiveRoutes(bb, () => owner);
  registerTaxPlanningRoutes(bb, {
    resolveActor: () => owner, bank: { unmatched: () => [] }, today: () => "2026-10-12",
    financials: { read: ({ on }) => ({
      source: "Проверочный реестр",
      data: { entries: [{ side: on.endsWith("03-31") ? "deductible" : "output", recognizedOn: on, vatMinor: "16800" }] },
      gaps: on.startsWith("2027") ? ["Нет закрытого реестра"] : [],
    }) },
  });
  const call = (method, input) => harness.behavior.callRpc("taxPlanning." + method, input);
  const archive = input => harness.behavior.callRpc("taxArchive.add", input);
  const selection = { taxpayerId: "autoname", profileId: "iva", on: "2026-09-30" };
  await call("saveProfile", {
    id: "iva", taxpayerId: "autoname", startsOn: "2026-01-01", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
    verification: { checkedOn: "2026-01-05", gestor: "Gestoría de prueba", reference: "Documento 036" },
  });
  await call("saveScenario", {
    id: "extra", taxpayerId: "autoname", reason: "Дополнительная операция",
    vatEntries: [{ side: "output", recognizedOn: "2026-09-28", vatMinor: "1200" }],
  });
  await call("saveForecast", { ...selection, id: "base", correction: { amountMinor: "14000", reason: "Решение" } });
  await call("saveForecast", { ...selection, id: "extra-version", scenarioId: "extra" });
  await call("saveForecast", { ...selection, id: "incomplete", on: "2027-03-31" });
  await archive({ kind: "period", id: "p", taxpayerId: "autoname", year: 2026, code: "3T" });
  await archive({ kind: "document", id: "doc", periodId: "p", name: "test.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" });
  await archive({ kind: "declaration", id: "decl", periodId: "p", model: "303", formVersion: "2026", documentId: "doc", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await archive({ kind: "payment", id: "pay", periodId: "p", declarationId: "decl", documentId: "doc", paidOn: "2026-10-15", minor: "15000", reference: "Recibo" });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(2500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  let refused;
  await page.exposeFunction("planning", (method, input) => {
    if (method === refused) throw new Error("Доступ к операции запрещён");
    return call(method, input);
  });
  await page.setContent('<html lang="ru"><body class="ledger-theme"><div id="root"></div></body></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

  await page.getByRole("button", { name: /2026-09-30.*Базовый прогноз/ }).click();
  const chart = page.getByRole("region", { name: /Расчёт, резерв и оплата/ });
  await chart.getByText("140,00 €", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Сверить оплату" }).click();
  await chart.getByText("150,00 €", { exact: true }).first().waitFor();
  await chart.getByText("−18,00 €", { exact: true }).first().waitFor();
  await chart.getByText("18,00 €", { exact: true }).first().waitFor();
  const versions = page.getByRole("region", { name: "Сравнение версий", exact: true });
  await versions.getByText("180,00 €", { exact: true }).first().waitFor();
  assert.equal(await versions.getByText(/2027-03-31/).count(), 0);

  const table = chart.locator("summary");
  await table.focus();
  await page.keyboard.press("Enter");
  await chart.getByRole("table").waitFor();
  const bar = chart.locator('[data-ledger-series="forecast"]').last();
  const node = await bar.elementHandle();
  const palette = () => chart.locator(".ledger-chart-bar, .ledger-chart-key, .ledger-chart-axis, dt")
    .evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element);
      if (element.matches(".ledger-chart-axis")) return style.borderInlineStartColor;
      return element.matches("dt") ? style.color : style.backgroundColor;
    }));
  const before = await palette();
  await page.evaluate(() => {
    document.documentElement.style.colorScheme = "dark";
    document.documentElement.style.setProperty("--foreground", "#faf4ee");
    document.documentElement.style.setProperty("--muted-foreground", "#adbecf");
    document.documentElement.style.setProperty("--timeline-accent", "#ffae85");
    document.documentElement.style.setProperty("--warning-text", "#efbd70");
  });
  const after = await palette();
  assert.equal(after.length, before.length);
  assert.ok(after.every((color, index) => color !== before[index]));
  assert.equal(await bar.evaluate(element => getComputedStyle(element).animationName), "none");
  assert.equal(await node.evaluate(element => element.isConnected), true);
  assert.equal(await table.evaluate(element => element === document.activeElement && element.parentElement.open), true);
  await page.setViewportSize({ width: 320, height: 840 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  refused = "compare";
  await page.getByRole("button", { name: "Сверить оплату" }).click();
  await page.getByRole("alert").getByText("Доступ к операции запрещён").waitFor();
  assert.equal(await chart.getByText("150,00 €", { exact: true }).count(), 0);

  const label = name => page.getByLabel(name, { exact: true });
  const calculate = () => page.getByRole("button", { name: "Рассчитать" }).click();
  await label("Подтверждённый профиль").selectOption("iva");
  await label("Период").selectOption("2026-09-30");
  await label("Сценарий").selectOption("extra");
  await calculate();
  await chart.getByText("180,00 €", { exact: true }).first().waitFor();
  await label("Сценарий").selectOption("");
  assert.equal(await chart.count(), 0);
  await label("Период").selectOption("2026-03-31");
  await calculate();
  await chart.getByText("−168,00 €", { exact: true }).first().waitFor();
  const signedBar = chart.locator('[data-ledger-series="forecast"]').last();
  assert.equal(await signedBar.evaluate(element => element.getBoundingClientRect().width > 0 &&
    Math.abs(element.getBoundingClientRect().right -
      element.previousElementSibling.getBoundingClientRect().left) < 1), true);
  await label("Период").selectOption("2027-03-31");
  await calculate();
  await chart.getByText("Нет данных для графика.").waitFor();
  refused = "preview";
  await calculate();
  await page.getByRole("alert").getByText("Доступ к операции запрещён").waitFor();
  assert.equal(await chart.count(), 0);
  assert.deepEqual(errors, []);
});

async function openOverview(t) {
  const bundle = await bundleFor('import "./overview-stand.mjs";');
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 900 } });
  page.setDefaultTimeout(2500);
  await page.setContent('<html lang="ru"><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  return page;
}

test("Обзор использует отдельную шкалу для RUB и EUR и показывает доступность данных", async t => {
  const page = await openOverview(t);
  const rub = page.getByRole("region", { name: "Поступления и расходы · RUB", exact: true });
  const eur = page.getByRole("region", { name: "Поступления и расходы · EUR", exact: true });
  await rub.getByText("1 000 000,00 RUB", { exact: true }).first().waitFor();
  await eur.getByText("34,50 EUR", { exact: true }).first().waitFor();
  await eur.getByText("Нет данных", { exact: true }).first().waitFor();
  assert.equal(await eur.getByText(/RUB/).count(), 0);
  const fraction = chart => chart.locator('.ledger-chart-bar[data-ledger-series="actual"]').first()
    .evaluate(element => element.getBoundingClientRect().width / element.parentElement.getBoundingClientRect().width);
  assert.equal(await fraction(rub), 1);
  assert.ok(Math.abs(await fraction(eur) - 0.9452) < 0.001);
  await eur.getByRole("heading", { name: "Август 2026" }).waitFor();
  await eur.getByRole("heading", { name: "Сентябрь 2026" }).waitFor();
  const status = page.getByRole("region", { name: "Статус оплаты счетов · EUR", exact: true });
  await status.getByText("0", { exact: true }).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);

  for (const [state, message] of [
    ["loading", "Загрузка…"], ["forbidden", "Недостаточно прав."], ["error", "Не удалось загрузить данные."],
    ["empty", "Нет подтверждённых данных за период."],
  ]) {
    await page.evaluate(state => window.showOverview(state), state);
    await page.getByText(message, { exact: true }).waitFor();
    assert.equal(await eur.count(), 0);
    assert.equal(await status.count(), 0);
  }
});


test("Столбцы и легенда оплаты используют контрастные токены хоста в обеих темах", async t => {
  const page = await openOverview(t);
  const status = page.getByRole("region", { name: "Статус оплаты счетов · EUR", exact: true });
  const series = [
    { name: "actual", tone: "success" },
    { name: "threshold", tone: "warning" },
    { name: "forecast", tone: "error" },
  ];
  const paidBar = status.locator('.ledger-chart-bar[data-ledger-series="actual"]');
  const node = await paidBar.elementHandle();
  for (const [mode, hostTokens] of [
    ["light", { foreground: "#1d1b20", card: "#fafafa", "success-foreground": "#18492a",
      "warning-text": "#684000", "destructive-text": "#831e35" }],
    ["dark", { foreground: "#faf4ee", card: "#16161c", "success-foreground": "#86ec9f",
      "warning-text": "#efbd70", "destructive-text": "#ff9cb2" }],
  ]) {
    await page.evaluate(({ mode, hostTokens }) => {
      const host = document.documentElement.style;
      host.colorScheme = mode;
      for (const [token, value] of Object.entries(hostTokens)) host.setProperty("--" + token, value);
    }, { mode, hostTokens });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    for (const { name, tone } of series) {
      const marks = status.locator(`[data-ledger-series="${name}"]`);
      assert.equal(await marks.count(), 2, `${mode}/${tone}: столбец и маркер`);
      for (const mark of await marks.all()) {
        const { ink, wash, fill } = await mark.evaluate((element, tone) => {
          const probe = document.createElement("span");
          element.parentElement.append(probe);
          probe.style.backgroundColor = `var(--ledger-${tone}-ink)`;
          const ink = getComputedStyle(probe).backgroundColor;
          probe.style.backgroundColor = `var(--ledger-${tone}-wash)`;
          const wash = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { ink, wash, fill: getComputedStyle(element).backgroundColor };
        }, tone);
        assert.equal(fill, ink, `${mode}/${tone}: цвет метки равен ink`);
        assert.notEqual(fill, wash, `${mode}/${tone}: цвет метки отличается от wash`);
      }
    }
  }
  assert.equal(await node.evaluate(element => element.isConnected), true);
});

test("Некорректный счётчик оплаты оставляет остальные значения доступными", async t => {
  const page = await openOverview(t);
  const status = page.getByRole("region", { name: "Статус оплаты счетов · EUR", exact: true });
  await status.locator("dd").filter({ hasText: /^3$/ }).waitFor();
  await page.evaluate(() => window.showOverview("ready", { paid: 1.5, partial: -1 }));
  await status.locator("dd").filter({ hasText: /^1$/ }).waitFor();
  assert.equal(await status.locator("dd").filter({ hasText: /^Нет данных$/ }).count(), 2);
  assert.equal(await status.locator(".ledger-chart-bar").count(), 1);
});
