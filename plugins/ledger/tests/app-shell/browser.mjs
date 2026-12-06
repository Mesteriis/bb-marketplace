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
  await page.locator(".ledger-header").getByText("Октябрь 2026", { exact: true }).waitFor();
  await section("История").click();
  await page.getByText("client · 2026-10", { exact: true }).waitFor();
  await section("Обзор").click();
  await button("Открыть клиентов").click();
  await heading("Клиенты").waitFor();
  assert.equal(await focused(main), true);
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("client");
  await section("Договоры").click();
  await page.getByRole("region", { name: "Договор T-01" }).waitFor();
  assert.equal(await client.inputValue(), "client");

  for (const screen of ["Закрытие месяца", "Счета"]) {
    await section(screen).click();
    await page.getByText("Сначала выберите контур и расчётный счёт договора.", { exact: true }).waitFor();
    assert.equal(await button("Выйти").isVisible(), true);
  }
  assert.deepEqual(billingCalls, []);
  await section("Договоры").click();
  await page.getByRole("region", { name: "Договор T-01" }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = button("Меню разделов");
  await menu.click();
  assert.equal(await focused(section("Договоры")), true);
  await page.keyboard.press("Escape");
  assert.equal(await focused(menu), true);
  await menu.click();
  await section("Время и встречи").click();
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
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
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  assert.equal(await heading("Активный таймер").count(), 0);
  const logoutResponse = page.waitForResponse(origin + prefix + "/owner/revoke");
  await button("Выйти").click();
  assert.equal((await logoutResponse).status(), 204);
  await password.waitFor();
  assert.equal(revoked, 1);
  assert.equal(await focused(password), true);
  assert.deepEqual(errors, []);
});

async function captureSchemes(page, name) {
  if (!process.env.LEDGER_SHELL_CAPTURE) return;
  await page.addStyleTag({ content: ":root { color-scheme: light dark; }" });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} ${width}`);
      await page.screenshot({ fullPage: true, path: resolve(process.env.LEDGER_SHELL_CAPTURE, `${name}-${width}-${colorScheme}.png`) });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 960 });
}

async function openConnected(t, rpc, post) {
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
        await route.fulfill({ status: 400, json: { code: error.code, message: error.message } });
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
  const month = () => page.getByRole("group", { name: "Расчётный месяц" }).locator("output");
  await page.getByLabel("Ключ доступа").fill(credential);
  await button("Войти").click();
  return { page, errors, billingSelections, button, section, heading, month };
}

test("подключённые экраны проводят от проверок месяца до скачивания архивной версии", { timeout: 45_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { quarterFixture, scope } = await import("../server/quarter-fixture.ts");
  const { bb, harness, rpc, token, post, close, attach, pdf } = await quarterFixture(t);
  await rpc("registry.add", { token, kind: "project", id: scope.projectId, clientId: "customer",
    name: "Synthetic project", jiraInstance: "jira", jiraProjectKey: "TEST" });
  await rpc("registry.add", { token, kind: "business", id: "another-tax", name: "Synthetic other company" });
  await rpc("registry.add", { token, kind: "rate", id: "itq-november", projectId: scope.projectId, contractId: "itq",
    minor: "290000", currency: "RUB", unit: "hour", source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null });
  const expenseId = "open-receipt";
  await rpc("expense_save", { token, projectId: scope.projectId, id: expenseId, supplier: "Учебный поставщик",
    category: "other", date: "2026-11-12", minor: "2499", currency: "EUR", basis: "Учебный чек" });
  await rpc("expense_original_upload", { token, projectId: scope.projectId, expenseId,
    kind: "receipt", name: "test.pdf", source: { kind: "manual" }, content: pdf.toString("base64") });
  await rpc("expenses.requestCompensation", { token, projectId: scope.projectId, expenseId, clientId: "customer" });
  await rpc("registry.add", { token, kind: "contract", id: "unconfigured", clientId: "customer", reference: "T-04" });
  const firstContract = { clientId: "customer", contractId: "itq" };
  await rpc("registry.setSettlement", { token, ...firstContract, contour: "autonomo", currency: "EUR", accountId: "test-bank" });
  for (const [id, reference, contour, accountId] of [
    ["second", "T-02", "autonomo", "second-bank"],
    ["employment", "T-03", "employment", "salary-bank"],
  ]) {
    await rpc("registry.add", { token, kind: "contract", id, clientId: "customer", reference, conversion: { kind: "none" } });
    await rpc("registry.setSettlement", { token, clientId: "customer", contractId: id, contour, currency: contour === "employment" ? "RUB" : "EUR", accountId });
  }
  const octoberMeeting = { id: "past", title: "Октябрьская встреча", recordingStartedAt: Date.parse("2026-10-12T10:00:00Z"),
    endedAt: Date.parse("2026-10-12T10:01:00Z"), durationSec: 60 };
  harness.sdk.stub("plugins.callRpc", ({ method }) => {
    if (method === "meetings.list") return { meetings: [octoberMeeting] };
    if (method === "meetings.get") return { meeting: octoberMeeting };
    throw new Error(method);
  });
  await rpc("registry.add", { token, kind: "project", id: "local", name: "Local", clientId: "customer" });
  for (const [contractId, endsBefore] of [["itq", "2026-11-01"], ["second", "2026-10-25"]]) {
    await rpc("registry.add", { token, kind: "rate", id: "local-" + contractId, projectId: "local", contractId,
      startsOn: "2026-10-01", endsBefore, unit: "hour", currency: "RUB", minor: "100", source: "Реестр" });
  }
  await rpc("registry.add", { token, kind: "project", id: "november", name: "November project", clientId: "customer" });
  for (const [id, startsOn, endsBefore] of [["parallel", "2026-10-15", "2026-10-20"], ["nov", "2026-11-01", null]]) {
    await rpc("registry.add", { token, kind: "rate", id, projectId: "november", contractId: "employment",
      startsOn, endsBefore, unit: "hour", currency: "RUB", minor: "200", source: "Реестр" });
  }
  await rpc("registry.update", { token, kind: "contract", id: "employment", clientId: "customer", reference: "T-03",
    conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Договор" } });
  await rpc("registry.add", { token, kind: "project", id: "past-project", name: "Past project", clientId: "customer",
    jiraProjectKey: "PAST", jiraInstance: "jira" });
  await rpc("registry.add", { token, kind: "rate", id: "past-only", projectId: "past-project", contractId: "itq",
    startsOn: "2026-10-01", endsBefore: "2026-11-01", unit: "hour", currency: "RUB", minor: "100", source: "Реестр" });
  const statement = { token, ...firstContract, account: "test-bank",
    csv: "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic" };
  const batch = await rpc("bank.previewImport", statement);
  await rpc("bank.applyImport", { ...statement, confirmation: batch.token });
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");

  const { page, errors, billingSelections, button, section, heading, month } = await openConnected(t, rpc, post);
  assert.equal(await month().textContent(), "Ноябрь 2026");
  // The only autónomo client is chosen by itself; this walk starts from the overview of all clients.
  const barClient = page.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Клиент", exact: true });
  await page.waitForFunction(() => document.querySelector('[aria-label="Контекст расчётов"] select')?.value === "customer");
  await barClient.selectOption("");
  await page.getByText("Последние события", { exact: true }).waitFor();
  await page.getByText("Выпуск счёта", { exact: true }).waitFor();
  assert.equal(await button("Открыть задачу «Подтвердить перенос MacTower»").count(), 0);
  assert.equal(await section("Перенос MacTower").count(), 0);
  await section("Клиенты").click();
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("customer");
  await t.test("подсказка EUR следует выбранному контуру", async () => {
    const profile = page.getByRole("region", { name: "Расчёты по договору" });
    await profile.getByRole("combobox", { name: "Договор", exact: true }).selectOption("employment");
    await profile.getByText("Изменить настройки расчётов").click();
    const hint = profile.getByText("Для пересчёта по курсу ЦБ выберите валюту EUR.");
    assert.equal(await hint.count(), 0);
    await profile.getByLabel("Вид учёта").selectOption("autonomo");
    await hint.waitFor();
    await profile.getByLabel("Вид учёта").selectOption("employment");
    assert.equal(await hint.count(), 0);
  });
  await t.test("ручная запись получает договоры дня события, таймер — сегодняшнего", async () => {
    const current = await rpc("time.calendar", { token, view: "month", anchor: "2026-11-01" });
    assert.deepEqual(current.entries, []);
    await section("Время и встречи").click();
    await button("Добавить время").click();
    const manual = page.getByRole("form", { name: "Добавить время" });
    const task = manual.getByLabel("Задача", { exact: true });
    const day = manual.getByLabel("Дата", { exact: true });
    await task.fill("local-task");
    await manual.getByLabel("Длительность, минут").fill("1");
    const binding = manual.getByRole("combobox", { name: "Договор", exact: true });
    const project = manual.getByRole("combobox", { name: "Проект", exact: true });
    await day.fill("12.09.2026");
    await manual.getByText("На эту дату нет ставки", { exact: true }).waitFor({ state: "attached" });
    assert.equal(await manual.evaluate(f => f.checkValidity()), false);
    await day.fill("12.10.2026");
    await binding.selectOption("second");
    assert.equal(await project.inputValue(), "local");
    assert.deepEqual(await binding.locator("option").evaluateAll(items => items.map(i => i.value)), ["", "itq", "second"]);
    await day.fill("16.10.2026");
    await project.locator('option[value="november"]').waitFor({ state: "attached" });
    assert.equal(await project.inputValue(), "local");
    assert.equal(await binding.inputValue(), "second");
    await day.fill("26.10.2026");
    await binding.waitFor({ state: "detached" });
    await project.locator('option[value="local"]').waitFor({ state: "attached" });
    assert.equal(await project.inputValue(), "local");
    await day.fill("16.10.2026");
    await binding.waitFor();
    assert.equal(await binding.inputValue(), "itq");
    await project.selectOption("november");
    await binding.waitFor({ state: "detached" });
    await project.selectOption("local");
    await binding.selectOption("second");
    await day.fill("02.11.2026");
    await project.locator('option[value="november"]').waitFor({ state: "attached" });
    assert.deepEqual(await project.locator("option").evaluateAll(items => items.map(i => i.value)), ["", "november"]);
    assert.equal(await project.inputValue(), "november");
    assert.equal(await binding.count(), 0);
    assert.equal(await manual.evaluate(f => f.checkValidity()), true);
    await day.fill("13.10.2026");
    await binding.waitFor();
    assert.equal(await project.inputValue(), "local");
    assert.equal(await binding.inputValue(), "");
    await binding.selectOption("second");
    await button("Добавить черновик").click();
    await page.getByText("Черновик добавлен.", { exact: true }).waitFor();
    // A second draft on a day of the other contract.
    await task.fill("local-task");
    await manual.getByLabel("Длительность, минут").fill("1");
    await day.fill("16.10.2026");
    await project.locator('option[value="local"]').waitFor({ state: "attached" });
    await project.selectOption("local");
    await binding.selectOption("itq");
    await button("Добавить черновик").click();
    await page.getByText("Черновик добавлен.", { exact: true }).waitFor();
    // The timer resolves the task for today: no day entered.
    const today = page.waitForResponse(r => r.url().endsWith("/rpc") && r.request().postDataJSON().method === "workspace.time");
    await task.fill("local-task");
    assert.deepEqual((await (await today).json()).targets.map(row => [row.target.projectId, row.target.contractId]), [["november", "employment"]]);
    await project.locator('option[value="november"]').waitFor({ state: "attached" });
    assert.equal(await project.inputValue(), "november");
    assert.equal(await binding.count(), 0);
    await task.fill("PAST-1");
    await day.fill("12.10.2026");
    await project.locator('option[value="past-project"]').waitFor({ state: "attached" });
    assert.equal(await project.inputValue(), "past-project");
    const past = await rpc("time.calendar", { token, view: "month", anchor: "2026-10-01" });
    assert.deepEqual(past.entries.filter(row => row.target?.taskId === "local-task").map(row => [row.target.projectId, row.target.contractId]).sort(),
      [["local", "itq"], ["local", "second"]]);
  });

  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  createTimeStore(bb.storage.database()).insert({
    id: "open-meeting", source: "meeting", sourceId: "test-meeting", state: "draft", remoteId: null,
    target: { projectId: scope.projectId, contractId: "itq", taskId: "TEST-1", jira: { instance: "jira", issueKey: "TEST-1" } },
    startedAt: "2026-11-04T08:00:00Z", seconds: 3600, comment: "",
  });
  await section("Обзор").click();
  const contract = page.getByRole("combobox", { name: "Договор", exact: true });
  await contract.selectOption("itq");
  const pending = page.getByRole("region", { name: "Ближайшие сверки" });
  await pending.waitFor();
  // November is not over: no close row yet; the October statement, the month's open check, the expense the client
  // still has to reimburse and an unpaid invoice wait.
  assert.deepEqual((await pending.locator("li").allInnerTexts()).map(text => text.split("\n").slice(0, 2)), [
    ["test-bank · EUR", "Выписка за октябрь 2026"], ["Объяснить банковское расхождение", "Проверка месяца · ноябрь 2026"],
    ["К компенсации", "Synthetic client · траты ждут возмещения"], ["Счета к оплате", "Не оплачено: 1 · частично: 0"],
  ]);
  await pending.getByRole("button", { name: "К тратам к компенсации: К компенсации, Synthetic client · траты ждут возмещения" }).click();
  await heading("Расходы и компенсации").waitFor();
  // The row opens the expenses with the «К компенсации» filter on.
  await page.getByRole("table", { name: "Траты к компенсации" }).getByText("Учебный поставщик", { exact: true }).waitFor();
  // The filter lasts while the owner stays on the expenses: leaving the section drops it.
  await section("Обзор").click();
  await pending.waitFor();
  await section("Расходы и компенсации").click();
  await page.getByRole("table", { name: "Расходы за ноябрь 2026" }).getByText("Учебный поставщик", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "К компенсации", exact: true }).first().getAttribute("aria-pressed"), "false");
  await section("Обзор").click();
  await pending.getByRole("button", { name: "К сверке", exact: true }).click();
  await heading("Банковская сверка").waitFor();
  await section("Обзор").click();
  await pending.getByRole("button", { name: "К сверке: Счета к оплате, Не оплачено: 1 · частично: 0" }).click();
  await heading("Банковская сверка").waitFor();
  // «К сверке» opened the October statement's month; the walk goes on in November.
  assert.equal(await month().textContent(), "Октябрь 2026");
  await page.getByRole("region", { name: "Контекст расчётов" }).getByRole("button", { name: "Следующий месяц" }).click();
  assert.equal(await month().textContent(), "Ноябрь 2026");
  await section("Закрытие месяца").click();
  // The close path: the draft keeps «Время собрано» current, the refusal is the rate step's obstacle.
  const path = page.getByRole("list", { name: "Закрытие месяца" });
  const stepStates = () => path.locator(":scope > li").evaluateAll(items => items.map(item =>
    [item.querySelector(".ledger-step-label").firstChild.textContent, item.dataset.state]));
  await path.getByRole("alert").filter({ hasText: "В договоре не выбрано правило пересчёта валюты." }).waitFor();
  assert.deepEqual(await stepStates(), [["Время собрано", "active"], ["Встречи разобраны", "done"],
    ["Курс подтверждён", "blocked"], ["Расчёт", "waiting"], ["Закрыт", "waiting"]]);
  await path.getByRole("button", { name: "Открыть время", exact: true }).click();
  await heading("Время и встречи").waitFor();
  await section("Закрытие месяца").click();
  await path.getByRole("button", { name: "Открыть время", exact: true }).waitFor();
  await page.getByRole("alert", { name: "Подключения Jira" }).getByText(
    "Synthetic client: Jira не подключена (jira: нет подключения). Списания, внесённые только в Jira, в расчёт не попадут.",
    { exact: true }).waitFor();
  assert.equal(await page.getByText("Данные Ledger изменились", { exact: false }).count(), 0,
    "Предметный отказ расчёта не подменяется общим текстом");
  await captureSchemes(page, "month-close-refusal-reason");

  await contract.selectOption("second");
  await path.locator(":scope > li").first().getByText("Все записи месяца отправлены.", { exact: true }).waitFor();
  await section("Счета").click();
  await page.getByRole("region", { name: "Счета за год" }).getByText("За 2026 год счетов нет.", { exact: true }).waitFor();
  await contract.selectOption("itq");
  await page.getByRole("region", { name: "Счета за год" }).getByRole("cell", { name: "6", exact: true }).waitFor();
  await contract.selectOption("employment");
  await page.getByText("Расчёт месяца доступен договорам autónomo.", { exact: true }).waitFor();
  await section("Закрытие месяца").click();
  await page.getByText("Расчёт месяца доступен договорам autónomo.", { exact: true }).waitFor();
  await section("Обзор").click();
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  await bar.getByText("salary-bank · RUB", { exact: true }).waitFor();
  await bar.getByText("Трудовой договор", { exact: true }).waitFor();
  // The employment overview: the same blocks in roubles, without meetings or a close row.
  await page.getByRole("region", { name: "Итоги месяца · RUB" }).waitFor();
  assert.equal(await page.getByRole("region", { name: "Ближайшие сверки" }).getByText(/Встречи|Закрытие/).count(), 0);
  assert.equal(await page.getByText("Начисления", { exact: true }).count(), 0);
  assert.equal(await button("Выйти").isVisible(), true);

  await contract.selectOption("unconfigured");
  await page.getByText("Сначала выберите контур и расчётный счёт договора.", { exact: true }).waitFor();
  assert.equal(await button("Выйти").isVisible(), true);
  assert.deepEqual([...new Set(billingSelections.map(([, id]) => id))].sort(), ["itq", "second"]);
  assert.ok(billingSelections.some(([rpc, id]) => rpc === "billing.latest" && id === "second"));

  // The quarter belongs to the taxpayer: whatever client is chosen, the bar asks for the business and the quarter,
  // and the package is issued for the business's autónomo project.
  await section("Клиенты").click();
  await client.selectOption("");
  await section("Квартальный пакет").click();
  const quarterBar = page.getByRole("region", { name: "Контекст расчётов" });
  await quarterBar.getByRole("group", { name: "Квартал" }).getByText("4 квартал 2026", { exact: true }).waitFor();
  assert.equal(await quarterBar.getByRole("combobox", { name: "Клиент", exact: true }).count(), 0);
  assert.equal(await quarterBar.getByRole("combobox", { name: "Проект", exact: true }).count(), 0);
  // Several autónomo projects of the business: the package asks which one it is issued for.
  await page.getByRole("combobox", { name: "Проект пакета", exact: true }).selectOption(scope.projectId);
  // The client has two contracts in euros: the package takes the account of the chosen one.
  await page.getByRole("combobox", { name: "Расчётный счёт пакета", exact: true }).selectOption("test-bank");
  await button("Собрать пакет").click();
  await button("Подтвердить выпуск").click();
  await button("Сохранить в архив AEAT").click();
  await button("Открыть архив").waitFor();
  assert.equal(await button("Собрать пакет").isDisabled(), true);
  await button("Открыть архив").click();
  // The taxpayer's package archive.
  await heading("Архив пакетов").waitFor();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Открыть пакет: 4 квартал 2026, версия 1$/ }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "gestoria-2026-Q4-v1.zip");
  const [archived] = await rpc("export.listArchivedQuarters", { token });
  const expected = await rpc("export.readQuarter", { token, id: archived.id, format: "zip" });
  assert.deepEqual(await readFile(await file.path()), Buffer.from(expected.contentBase64, "base64"));
  if (process.env.BB_THREAD_STORAGE) {
    await page.screenshot({ path: resolve(process.env.BB_THREAD_STORAGE, "ledger-archive-1440.png"), fullPage: true });
  }
  await section("История").click();
  await page.getByRole("region", { name: "Лента событий" }).getByRole("cell", { name: /^Пакет сохранён в архив AEAT/ }).first().waitFor();
  await page.getByText("Закрытие месяца", { exact: true }).last().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.BB_THREAD_STORAGE) {
    await page.screenshot({ path: resolve(process.env.BB_THREAD_STORAGE, "ledger-history-390.png"), fullPage: true });
  }
  assert.deepEqual(errors, []);
});

test("История читает старый журнал и все виды новых записей через браузерный RPC", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { quarterFixture } = await import("../server/quarter-fixture.ts");
  const { rpc, token, post, close, attach } = await quarterFixture(t, { bindArchive: false });
  const write = (method, input) => rpc("registry." + method, { token, ...input });
  const add = input => write("add", input);
  const oldContract = { kind: "contract", id: "itq", clientId: "customer", reference: "ITQ" };
  const oldProject = { kind: "project", id: "project", clientId: "customer", name: "Учебный проект",
    jiraProjectKey: "TEST", jiraInstance: "jira" };
  await add({ ...oldProject, id: "legacy", jiraProjectKey: "LEGACY" });
  await add({ ...oldContract, id: "salary", reference: "Трудовой" });
  await write("setSettlement", { contractId: "salary", clientId: "customer", contour: "employment",
    currency: "RUB", accountId: "salary" });
  await write("employment.upload", { id: "pay", clientId: "customer", contractId: "salary", type: "payslip",
    year: 2026, month: 11, name: "pay.pdf", contentType: "application/pdf", contentBase64: "YQ==" });
  for (let i = 0; i < 12; i++) {
    await add({ kind: "personalIncome", id: "income-" + i, category: "salary", period: "2026-11",
      minor: "100", currency: "EUR", source: "Учебная ведомость", receivedOn: null });
  }
  assert.equal((await write("journal", { limit: 50 })).items.length, 19);
  await write("update", { expected: oldContract, record: { ...oldContract, importedArchive: "test-archive",
    conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Учебный договор" } } });
  await add(oldProject);
  await add({ ...oldProject, id: "other-project", jiraProjectKey: "OTHER" });
  await add({ kind: "contractVersion", id: "version", contractId: "itq", version: 1, startsOn: "2026-12-01", source: "Договор" });
  for (const projectId of ["project", "other-project"]) {
    await add({ kind: "rate", id: "rate-" + projectId, projectId, contractId: "itq", minor: "100",
      currency: "EUR", unit: "hour", source: "Договор", startsOn: "2026-11-01", endsBefore: null });
  }
  const renamed = { ...oldProject, name: "Новое название" };
  await write("update", { record: renamed, expected: oldProject });
  await write("update", { record: oldProject, expected: renamed });
  await add({ kind: "project", id: "local", clientId: "customer", name: "Без Jira" });
  await add({ kind: "rate", id: "dated", projectId: "local", contractId: "itq", minor: "100", currency: "EUR",
    unit: "hour", source: "Договор", startsOn: "2026-12-01", endsBefore: null });
  await write("closeRate", { id: "dated", endsBefore: "2026-12-02" });

  const direct = await write("journal", { limit: 50 });
  assert.equal(direct.items.length, 30);
  assert.equal(direct.next, null);
  assert.deepEqual(direct.items.slice(-5).map(row => [row.action, row.kind, row.recordId]), [
    ["update", "project", "project"], ["update", "project", "project"], ["add", "project", "local"],
    ["add", "rate", "dated"], ["closeRate", "rate", "dated"],
  ]);
  close("2026-11", 1);
  attach("2026-11", 1, "2026-12-01");
  const { page, section } = await openConnected(t, rpc, post);
  for (let visit = 0; visit < 2; visit++) {
    await section("История").click();
    const historyBar = page.getByRole("region", { name: "Контекст расчётов" });
    await historyBar.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("");
    // One feed by day: the invoice event and the registry journal in people's words, with section and object.
    const feed = page.getByRole("region", { name: "Лента событий" });
    await feed.getByRole("cell", { name: /^Выпуск счёта · № / }).first().waitFor();
    assert.equal(await feed.getByRole("alert").count(), 0);
    await feed.getByLabel("Раздел").selectOption("Реестр");
    const rows = feed.locator("tbody tr:not(.ledger-table-group)");
    assert.equal(await rows.count(), 30);
    // A project's name is free text the journal does not keep (review 1 of the second queue, finding 10): every entry names
    // the project by its current name, an earlier rename included.
    assert.deepEqual(await rows.evaluateAll(list => list.slice(0, 5).map(row => [...row.cells].slice(1).map(cell => cell.textContent))), [
      ["Завершена ставка", "Реестр", "Ставка · Без Jira"], ["Добавлена ставка", "Реестр", "Ставка · Без Jira"], ["Добавлен проект", "Реестр", "Без Jira"],
      ["Изменён проект", "Реестр", "Учебный проект"], ["Изменён проект", "Реестр", "Учебный проект"],
    ]);
    // The object leads to its section with its client and contract chosen, whatever was chosen before.
    await rows.first().getByRole("button", { name: "Открыть: Ставка · Без Jira" }).click();
    await page.getByRole("heading", { name: "Договоры", level: 1, exact: true }).waitFor();
    assert.equal(await historyBar.getByRole("combobox", { name: "Клиент", exact: true }).inputValue(), "customer");
    assert.equal(await historyBar.getByRole("combobox", { name: "Договор", exact: true }).inputValue(), "itq");
    await page.getByRole("region", { name: "Договор ITQ" }).waitFor();
    await section("История").click();
    await page.getByText("Журнал переноса MacTower", { exact: true }).click();
    await page.getByText("Подтверждённых партий пока нет.", { exact: true }).waitFor();
    await section("Обзор").click();
  }
  await write("update", { kind: "business", id: "test-tax", name: "Synthetic company", taxId: "TEST",
    address: "Учебный адрес", bankName: "Учебный банк", iban: "TEST", bic: "TEST", timeZone: "Europe/Madrid" });
  await write("update", { kind: "client", id: "customer", businessId: "test-tax", name: "Synthetic client",
    legalName: "Учебный клиент", address: "Учебный адрес", country: "ES", taxId: "TEST", taxKind: "es_business" });
  await add({ ...oldContract, id: "fixed", conversion: { kind: "none" } });
  await add({ kind: "signedFile", id: "signed", versionId: "version", signedOn: "2026-12-01",
    name: "signed.pdf", contentType: "application/pdf", contentBase64: "YQ==" });
  for (let i = 0; i < 17; i++) {
    await add({ kind: "project", id: "extra-" + i, clientId: "customer", name: "Учебный проект" });
  }
  await section("История").click();
  // The feed shows 50 events and loads the next ones on request; the journal is read to its newest entries.
  const feed = page.getByRole("region", { name: "Лента событий" });
  await feed.getByLabel("Раздел").selectOption("Реестр");
  const rows = feed.locator("tbody tr:not(.ledger-table-group)");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 50);
  await feed.getByRole("button", { name: "Показать ещё" }).click();
  assert.ok(await rows.count() > 50);
  assert.equal(await feed.getByRole("button", { name: "Показать ещё" }).count(), 0);
  const texts = await rows.evaluateAll(list => list.map(row => [...row.cells].slice(1).map(cell => cell.textContent).join(" · ")));
  for (const wanted of ["Добавлен подписанный файл · Реестр · signed.pdf", "Изменён предприниматель · Реестр · Synthetic company",
    // The client had no type before this change: its name is personal and stays out of the journal (owner's word, 2nd queue).
    "Изменён клиент · Реестр · Скрыто", "Добавлен договор · Реестр · ITQ", "Добавлен проект · Реестр · Учебный проект"]) {
    assert.ok(texts.includes(wanted), wanted);
  }
  assert.equal(texts.some(text => text.includes("Synthetic client")), false);
});

test("Закрытие месяца называет причину ручного подтверждения курса", { timeout: 30_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { quarterFixture, scope } = await import("../server/quarter-fixture.ts");
  const { rpc, token, post } = await quarterFixture(t);
  const itq = { kind: "contract", id: "itq", clientId: "customer", reference: "ITQ", importedArchive: "test-archive" };
  await rpc("registry.update", { token, expected: itq,
    record: { ...itq, conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Учебный договор" } } });
  await rpc("registry.setSettlement", { token, clientId: "customer", contractId: "itq", contour: "autonomo",
    currency: "EUR", accountId: "test-bank" });
  await rpc("registry.add", { token, kind: "contractVersion", id: "itq-v1", contractId: "itq", version: 1,
    startsOn: "2026-01-01", source: "Учебный договор" });
  await rpc("registry.add", { token, kind: "project", id: scope.projectId, clientId: "customer", name: "Synthetic project" });
  await rpc("registry.add", { token, kind: "rate", id: "itq-november", projectId: scope.projectId, contractId: "itq",
    minor: "290000", currency: "RUB", unit: "hour", source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null });
  await assert.rejects(rpc("billing.preview", { token, contractId: "itq", month: "2026-11", compensations: [] }),
    { code: "conflict", message: "Для курса требуется отдельное ручное подтверждение." });

  const { page, errors, button, section, heading } = await openConnected(t, rpc, post);
  await section("Клиенты").click();
  await page.getByRole("combobox", { name: "Клиент", exact: true }).selectOption("customer");
  await section("Закрытие месяца").click();
  await heading("Подтверждение ручного курса").waitFor();
  // The form lives in the current step «Курс подтверждён», which names the reason.
  const current = page.getByRole("list", { name: "Закрытие месяца" }).locator('[aria-current="step"]');
  await current.getByText("Курс подтверждён", { exact: false }).first().waitFor();
  await current.getByText("Производственный календарь месяца не подтверждён: укажите последний рабочий день и курс ЦБ вручную.",
    { exact: true }).waitFor();
  await current.getByRole("heading", { name: "Подтверждение ручного курса" }).waitFor();
  assert.equal(await page.getByText("Данные Ledger изменились", { exact: false }).count(), 0);
  // Like BB, the stand lets the page follow the system scheme; Ledger then resolves its tokens from it.
  await page.addStyleTag({ content: ":root { color-scheme: light dark; }" });
  const readiness = page.getByRole("list", { name: "Закрытие месяца" });
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const colors = await readiness.evaluate(card => {
        const shell = card.closest(".ledger-shell, .ledger-theme");
        const channel = value => value.match(/\d+/g).slice(0, 3).map(Number).reduce((sum, part) => sum + part, 0);
        return { wash: channel(getComputedStyle(shell).backgroundColor), ink: channel(getComputedStyle(card).color) };
      });
      assert.equal(colors.wash < colors.ink, colorScheme === "dark", `Тема ${colorScheme} у экрана ручного курса`);
      if (process.env.LEDGER_SHELL_CAPTURE) await page.screenshot({ fullPage: true,
        path: resolve(process.env.LEDGER_SHELL_CAPTURE, `month-close-manual-rate-${width}-${colorScheme}.png`) });
    }
  }
  assert.deepEqual(errors, []);
});

test("Клиенты: список с контуром по данным сервера, без правки предпринимателя; карточка следует за клиентом", { timeout: 30_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { quarterFixture } = await import("../server/quarter-fixture.ts");
  const { rpc, token, post } = await quarterFixture(t);
  await rpc("registry.setSettlement", { token, clientId: "customer", contractId: "itq", contour: "autonomo",
    currency: "EUR", accountId: "test-bank" });
  const employee = { kind: "business", id: "employee", name: "Synthetic employee", timeZone: "Europe/Madrid" };
  await rpc("registry.add", { token, ...employee });
  await rpc("registry.add", { token, kind: "client", id: "employer", businessId: "employee", name: "Synthetic employer" });
  await rpc("registry.add", { token, kind: "contract", id: "salary", clientId: "employer", reference: "Salary",
    conversion: { kind: "none" } });
  await rpc("registry.setSettlement", { token, clientId: "employer", contractId: "salary", contour: "employment",
    currency: "RUB", accountId: "salary-bank" });

  const { page, errors, button, section } = await openConnected(t, rpc, post);
  await section("Клиенты").click();
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  // The list reads contours from the server's settlements; the business is edited in the settings only.
  const list = page.getByRole("list", { name: "Клиенты", exact: true });
  await list.getByText("Synthetic employer", { exact: true }).waitFor();
  const rows = await list.locator("li").evaluateAll(items => items.map(row =>
    [row.querySelector(".ledger-row-title").textContent, row.querySelector(".ledger-row-detail").textContent]));
  assert.deepEqual(rows.filter(([name]) => name === "Synthetic client" || name === "Synthetic employer"),
    [["Synthetic client", "Autónomo"], ["Synthetic employer", "Трудовой"]]);
  assert.equal(await button("Изменить предпринимателя").count(), 0);
  await list.getByRole("button", { name: "Открыть клиента Synthetic employer", exact: true }).click();
  assert.equal(await client.inputValue(), "employer", "Выбор в списке меняет клиента в контексте");
  await captureSchemes(page, "clients-employment-card");
  // An unsaved form asks before the context bar opens another client.
  await button("Новый проект").click();
  await page.getByLabel("Название", { exact: true }).fill("Несохранённый проект");
  await client.selectOption("customer");
  const leave = page.getByRole("dialog", { name: "Несохранённые изменения" });
  await leave.getByRole("button", { name: "Отмена", exact: true }).click();
  assert.equal(await client.inputValue(), "employer");
  assert.equal(await page.getByLabel("Название", { exact: true }).inputValue(), "Несохранённый проект");
  await client.selectOption("customer");
  await leave.getByRole("button", { name: "Открыть без сохранения", exact: true }).click();
  await page.getByRole("region", { name: "Клиент Synthetic client", exact: true }).waitFor();
  await client.selectOption("employer");

  // The client registry and the employment documents share one card; both must follow every client switch, and
  // the employment block reads no contracts of a client without an employment contract.
  const documents = page.getByRole("heading", { name: "Документы по трудовому договору", exact: true });
  const clientCard = name => page.getByRole("heading", { name, exact: true });
  for (const [id, name] of [["employer", "Synthetic employer"], ["customer", "Synthetic client"],
    ["employer", "Synthetic employer"], ["customer", "Synthetic client"], ["employer", "Synthetic employer"]]) {
    await client.selectOption(id);
    await clientCard(name).waitFor();
    // Only a client with an employment contract has the employment documents block.
    if (id === "employer") await documents.waitFor();
    await page.getByText("Загружаются трудовые договоры…", { exact: true }).waitFor({ state: "detached" });
    assert.equal(await documents.count(), id === "employer" ? 1 : 0, `Блоки трудовых документов у клиента ${id}`);
    assert.equal(await page.getByRole("button", { name: "Новый проект", exact: true }).count(), 1, `Реестр клиента ${id}`);
  }
  assert.deepEqual(errors, []);
});
