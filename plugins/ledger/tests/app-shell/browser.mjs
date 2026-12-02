import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup } from "../server/fixture.ts";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const nodePaths = process.env.LEDGER_TEST_MODULES.split(":");
const origin = "https://ledger.test";
const prefix = "/api/v1/plugins/makosh-ledger/http";
const credential = "A".repeat(43);

test("entry enforces Retry-After, preserves WorkScreens navigation and clears private context", { timeout: 30_000 }, async t => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
    alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
  });
  const { rpc, post, unlock } = await setup(t);
  const seed = await unlock();
  await rpc("registry.add", { token: seed, kind: "business", id: "business", name: "Company" });
  await rpc("registry.add", { token: seed, kind: "client", id: "client", businessId: "business", name: "Client 101" });
  await rpc("registry.add", { token: seed, kind: "contract", id: "contract", clientId: "client", reference: "T-01" });
  await post("/owner/revoke", seed);

  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  let attempts = 0;
  let token;
  let revoked = 0;
  const billingCalls = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route(origin + "/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/rpc") {
      const { method, input } = request.postDataJSON();
      if (method.startsWith("billing.") && !method.startsWith("billing.imported")) billingCalls.push(method);
      try {
        await route.fulfill({ json: await rpc(method, input) });
      } catch (error) {
        if (error.code !== "forbidden") throw error;
        await route.fulfill({ status: 403, json: { code: "forbidden" } });
      }
      return;
    }
    if (path.startsWith(prefix + "/owner/")) {
      const endpoint = path.slice(prefix.length);
      const bearer = request.headers().authorization.slice("Bearer ".length);
      if (endpoint === "/owner/unlock" && ++attempts === 1) {
        await route.fulfill({ status: 429, headers: { "retry-after": "5" },
          json: { error: "too_many_unlock_attempts" } });
        return;
      }
      const response = await post(endpoint, bearer);
      const body = await response.text();
      if (endpoint === "/owner/unlock") token = JSON.parse(body).token;
      if (endpoint === "/owner/revoke" && response.ok) revoked++;
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body });
      return;
    }
    await route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
  });

  await page.clock.install();
  await page.goto(origin);
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });

  const button = name => page.getByRole("button", { name, exact: true });
  const password = page.getByLabel("Ключ доступа");
  const signIn = button("Войти");
  const main = page.getByRole("main");
  const nav = page.getByRole("navigation", { name: "Разделы" });
  const section = name => nav.getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true });
  const focused = locator => locator.evaluate(element => element === document.activeElement);
  const login = async () => {
    await password.fill(credential);
    await signIn.click();
  };

  assert.equal(await focused(password), true);
  assert.equal(await nav.count(), 0);
  await login();
  await page.getByText("Слишком много попыток входа в Ledger.", { exact: true }).waitFor();
  assert.equal(await password.inputValue(), "");
  assert.equal(await signIn.isDisabled(), true);
  await page.clock.fastForward(2500);
  assert.equal(await signIn.isDisabled(), true);
  await page.clock.fastForward(3000);
  await login();
  await heading("Обзор").waitFor();
  assert.equal(await focused(main), true);
  await page.getByText("Есть доступ к реестру").waitFor();
  await button("Выбрать контекст").click();
  await page.getByText("Октябрь 2026", { exact: true }).waitFor();
  await section("История").click();
  await page.getByText("client · 2026-10", { exact: true }).waitFor();
  await section("Обзор").click();
  await button("Открыть клиентов").click();
  await heading("Клиенты").waitFor();
  assert.equal(await focused(main), true);
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("client");
  await section("Договоры").click();
  await page.getByText("Открыть T-01", { exact: true }).waitFor();
  assert.equal(await client.inputValue(), "client");

  for (const screen of ["Закрытие месяца", "Счета"]) {
    await section(screen).click();
    await page.getByText("Сначала выберите контур и расчётный счёт договора.", { exact: true }).waitFor();
    assert.equal(await button("Выйти").isVisible(), true);
  }
  assert.deepEqual(billingCalls, []);
  await section("Договоры").click();
  await page.getByText("Открыть T-01", { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = button("Меню разделов");
  await menu.click();
  assert.equal(await focused(section("Договоры")), true);
  await page.keyboard.press("Escape");
  assert.equal(await focused(menu), true);
  await menu.click();
  await section("Время и встречи").click();
  await heading("Учтённое время").waitFor();
  await heading("Активный таймер").waitFor();
  assert.equal(await focused(main), true);
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);

  const response = await post("/owner/revoke", token);
  assert.equal(response.status, 204);
  await button("Обновить время").click();
  await password.waitFor();
  assert.equal(await focused(password), true);
  assert.equal(await page.getByText("Октябрь 2026", { exact: true }).count(), 0);
  await login();
  await page.getByText("Контекст не выбран", { exact: true }).waitFor();
  await menu.click();
  await section("Клиенты").click();
  await client.waitFor();
  assert.equal(await client.inputValue(), "");
  await menu.click();
  await section("Время и встречи").click();
  await heading("Учтённое время").waitFor();
  assert.equal(await heading("Активный таймер").count(), 0);
  const logoutResponse = page.waitForResponse(origin + prefix + "/owner/revoke");
  await button("Выйти").click();
  assert.equal((await logoutResponse).status(), 204);
  await password.waitFor();
  assert.equal(revoked, 1);
  assert.equal(await focused(password), true);
  assert.deepEqual(errors, []);
});

test("подключённые экраны проводят от проверок месяца до скачивания архивной версии", { timeout: 45_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { quarterFixture, scope } = await import("../server/quarter-fixture.ts");
  const { bb, rpc, token, post, close, attach, pdf } = await quarterFixture(t);
  await rpc("registry.add", { token, kind: "project", id: scope.projectId, clientId: "customer",
    name: "Synthetic project", jiraInstance: "jira", jiraProjectKey: "TEST" });
  await rpc("registry.add", { token, kind: "business", id: "another-tax", name: "Synthetic other company" });
  await rpc("registry.add", { token, kind: "rate", id: "itq-november", projectId: scope.projectId, contractId: "itq",
    minor: "290000", currency: "RUB", unit: "hour", source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null });
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  createTimeStore(bb.storage.database()).insert({
    id: "open-meeting", source: "meeting", sourceId: "test-meeting", state: "draft", remoteId: null,
    target: { projectId: scope.projectId, contractId: "itq", taskId: "TEST-1", jira: { instance: "jira", issueKey: "TEST-1" } },
    startedAt: "2026-11-04T08:00:00Z", seconds: 3600, comment: "",
  });
  const expenseId = "open-receipt";
  await rpc("expense_save", { token, projectId: scope.projectId, id: expenseId, supplier: "Учебный поставщик",
    category: "other", date: "2026-11-12", minor: "2499", currency: "EUR", basis: "Учебный чек" });
  await rpc("expense_original_upload", { token, projectId: scope.projectId, expenseId,
    kind: "receipt", name: "test.pdf", source: { kind: "manual" }, content: pdf.toString("base64") });
  await rpc("registry.add", { token, kind: "contract", id: "unconfigured", clientId: "customer", reference: "T-04" });
  const firstContract = { clientId: "customer", contractId: "itq" };
  await rpc("registry.setSettlement", { token, ...firstContract, contour: "autonomo", currency: "EUR", accountId: "test-bank" });
  for (const [id, reference, contour, accountId] of [
    ["second", "T-02", "autonomo", "second-bank"],
    ["employment", "T-03", "employment", "salary-bank"],
  ]) {
    await rpc("registry.add", { token, kind: "contract", id, clientId: "customer", reference, conversion: { kind: "none" } });
    await rpc("registry.setSettlement", { token, clientId: "customer", contractId: id, contour, currency: "EUR", accountId });
  }
  const statement = { token, ...firstContract, account: "test-bank",
    csv: "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic" };
  const batch = await rpc("bank.previewImport", statement);
  await rpc("bank.applyImport", { ...statement, confirmation: batch.token });
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
    alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const billingSelections = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route(origin + "/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/rpc") {
      const { method, input } = request.postDataJSON();
      if (method.startsWith("billing.") && !method.startsWith("billing.imported")) {
        billingSelections.push([method, input.contractId]);
      }
      try {
        await route.fulfill({ json: await rpc(method, input) });
      } catch (error) {
        await route.fulfill({ status: 400, json: { code: error.code } });
      }
    } else if (path.startsWith(prefix + "/owner/")) {
      const response = await post(path.slice(prefix.length), request.headers().authorization.slice("Bearer ".length));
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    } else {
      await route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
    }
  });
  await page.clock.setFixedTime(new Date("2026-10-31T21:30:00Z"));
  await page.goto(origin + "/connected");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const section = name => page.getByRole("navigation", { name: "Разделы" }).getByRole("button", { name, exact: true });
  const heading = name => page.getByRole("heading", { name, exact: true }).first();
  const month = () => page.getByText("Расчётный месяц", { exact: true }).locator("input");
  await page.getByLabel("Ключ доступа").fill(credential);
  await button("Войти").click();
  assert.equal(await month().inputValue(), "2026-11");
  await page.getByText("Последние события", { exact: true }).waitFor();
  await page.getByText("Выпуск счёта", { exact: true }).waitFor();
  assert.equal(await button("Открыть задачу «Подтвердить перенос MacTower»").count(), 0);
  assert.equal(await section("Перенос MacTower").count(), 0);
  await section("Клиенты").click();
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("customer");
  await section("Обзор").click();
  const contract = page.getByRole("combobox", { name: "Договор", exact: true });
  await contract.selectOption("itq");
  for (const [task, destination] of [
    ["Учесть встречу", "Время и встречи"],
    ["Проверить чек", "Расходы и компенсации"],
    ["Объяснить банковское расхождение", "Банковская сверка"],
  ]) {
    await button(`Открыть задачу «${task}»`).click();
    await heading(destination).waitFor();
    if (task === "Учесть встречу") await page.getByLabel("Ключ задачи Jira или идентификатор локальной задачи").waitFor();
    await section("Обзор").click();
  }
  await button("К закрытию месяца").click();
  await heading("Проверки перед закрытием").waitFor();
  await button("Открыть задачу «Проверить чек»").waitFor();

  await contract.selectOption("second");
  await page.getByText("Все проверки пройдены.", { exact: true }).waitFor();
  await section("Счета").click();
  await page.getByText("Нет закрытых расчётов для исходящих счетов.", { exact: true }).waitFor();
  await contract.selectOption("itq");
  await page.getByText("№ 6", { exact: false }).first().waitFor();
  await contract.selectOption("employment");
  await page.getByText("Расчёт месяца доступен договорам autónomo.", { exact: true }).waitFor();
  await section("Закрытие месяца").click();
  await page.getByText("Расчёт месяца доступен договорам autónomo.", { exact: true }).waitFor();
  await section("Обзор").click();
  await page.getByText("Трудовой договор · salary-bank · EUR", { exact: true }).waitFor();
  await button("Открыть задачу «Проверить чек»").waitFor();
  assert.equal(await page.getByText("Начисления", { exact: true }).count(), 0);
  assert.equal(await button("Выйти").isVisible(), true);

  await contract.selectOption("unconfigured");
  await page.getByText("Сначала выберите контур и расчётный счёт договора.", { exact: true }).waitFor();
  assert.equal(await button("Выйти").isVisible(), true);
  assert.deepEqual([...new Set(billingSelections.map(([, id]) => id))].sort(), ["itq", "second"]);
  assert.ok(billingSelections.some(([rpc, id]) => rpc === "billing.latest" && id === "second"));

  await section("Клиенты").click();
  await client.selectOption("");
  await section("Квартальный пакет").click();
  const taxpayer = page.getByRole("combobox", { name: "Налогоплательщик" });
  await taxpayer.selectOption("another-tax");
  await page.getByText("Пакет можно собрать после выставления счетов за квартал.", { exact: true }).waitFor();
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  await taxpayer.selectOption("test-tax");
  await button("Собрать пакет").click();
  await button("Подтвердить выпуск").click();
  await button("Сохранить в архив AEAT").click();
  await button("Открыть архив").waitFor();
  await taxpayer.selectOption("another-tax");
  await taxpayer.selectOption("test-tax");
  await button("Открыть архив").waitFor();
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  await button("Открыть архив").click();
  await heading("Архив пакетов").waitFor();
  const download = page.waitForEvent("download");
  await button("Открыть пакет").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "gestoria-2026-Q4-v1.zip");
  const [archived] = await rpc("export.listArchivedQuarters", { token });
  const expected = await rpc("export.readQuarter", { token, id: archived.id, format: "zip" });
  assert.deepEqual(await readFile(await file.path()), Buffer.from(expected.contentBase64, "base64"));
  if (process.env.BB_THREAD_STORAGE) {
    await page.screenshot({ path: resolve(process.env.BB_THREAD_STORAGE, "ledger-archive-1440.png"), fullPage: true });
  }
  await section("История").click();
  await page.getByText("Пакет сохранён в архив AEAT", { exact: true }).waitFor();
  await page.getByText("Закрытие месяца", { exact: true }).last().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.BB_THREAD_STORAGE) {
    await page.screenshot({ path: resolve(process.env.BB_THREAD_STORAGE, "ledger-history-390.png"), fullPage: true });
  }
  assert.deepEqual(errors, []);
});
