import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { setup } from "../server/fixture.ts";

const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const nodePaths = process.env.LEDGER_TEST_MODULES.split(":");

test("the mounted WorkScreens save client settlement and discard private data on scope changes", { timeout: 20_000 }, async t => {
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const nextToken = await unlock();
  const add = input => rpc("registry.add", { token, ...input });
  await add({ kind: "business", id: "business", name: "Company" });
  await add({ kind: "client", id: "client", businessId: "business", name: "Client 101" });
  await add({ kind: "contract", id: "contract", clientId: "client", reference: "T-01" });
  await add({ kind: "contract", id: "second-contract", clientId: "client", reference: "T-02" });
  await add({ kind: "client", id: "other", businessId: "business", name: "Client 202" });
  await add({ kind: "contract", id: "other-contract", clientId: "other", reference: "T-03" });

  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
    bundle: true, jsx: "automatic", write: false, outdir: "out", nodePaths,
    alias: { react: resolve(nodePaths[0], "react"), "react-dom": resolve(nodePaths[0], "react-dom") },
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const calls = [];
  let release;
  const delayed = new Promise(done => { release = done; });
  let calendarPending;
  const calendarStarted = new Promise(done => { calendarPending = done; });
  let delayFirstCalendar = false;
  await page.route("https://ledger.test/**", async route => {
    if (!route.request().url().endsWith("/rpc")) {
      await route.fulfill({ contentType: "text/html", body: '<html lang="ru"><meta charset="utf-8"><div id="root"></div></html>' });
      return;
    }
    const { sessionId, method, input } = route.request().postDataJSON();
    calls.push({ sessionId, method, input });
    const output = await rpc(method, { ...input, token: sessionId === "first" ? token : nextToken });
    if (method === "time.calendar" && sessionId === "first" && delayFirstCalendar) {
      calendarPending();
      await delayed;
      // The fetch can already be canceled by the old session.
      await route.fulfill({ json: output }).catch(() => undefined);
      return;
    }
    await route.fulfill({ json: output });
  });

  await page.goto("https://ledger.test/work");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const button = name => page.getByRole("button", { name, exact: true });
  const client = page.getByRole("combobox", { name: "Клиент", exact: true });
  await client.selectOption("client");
  await button("Маршрут клиентов").click();
  const profile = page.getByRole("region", { name: "Расчёты по договору" });
  const contract = profile.getByRole("combobox", { name: "Договор", exact: true });
  await profile.waitFor();
  assert.deepEqual(await contract.locator("option").allTextContents(), ["Выберите договор", "T-01", "T-02"]);
  await contract.selectOption("contract");
  await profile.getByText("Расчёты по этому договору не настроены.").waitFor();
  await profile.getByText("Изменить настройки расчётов").click();
  await profile.getByLabel("Вид учёта").selectOption("autonomo");
  await profile.getByLabel("Валюта расчётов").fill("eur");
  await profile.locator('input[name="accountId"]').fill("synthetic-account");
  await button("Сохранить настройки расчётов").click();
  await profile.getByText("synthetic-account", { exact: true }).waitFor();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 960 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.LEDGER_SCREENSHOT_DIR) {
      await page.screenshot({ path: resolve(process.env.LEDGER_SCREENSHOT_DIR, `client-settlement-${width}.png`) });
    }
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  assert.deepEqual(calls.filter(call => call.method.startsWith("registry.") &&
    /settlement/i.test(call.method)), [
    { sessionId: "first", method: "registry.settlementForContract", input: { clientId: "client", contractId: "contract" } },
    { sessionId: "first", method: "registry.setSettlement", input: {
      clientId: "client", contractId: "contract", contour: "autonomo", currency: "EUR", accountId: "synthetic-account",
    } },
    { sessionId: "first", method: "registry.settlementForContract", input: { clientId: "client", contractId: "contract" } },
  ]);
  await client.selectOption("other");
  await profile.getByText("Расчёты по этому договору не настроены.").waitFor();
  assert.equal(await profile.getByText("synthetic-account", { exact: true }).count(), 0);
  // The client card reads its Jira connections too; the settlement read is the last one of its kind.
  assert.deepEqual(calls.filter(call => /settlement/i.test(call.method)).at(-1), {
    sessionId: "first", method: "registry.settlementForContract", input: { clientId: "other", contractId: "other-contract" },
  });
  await client.selectOption("client");
  assert.equal(await contract.inputValue(), "");
  await button("Маршрут договоров").click();
  const contractDetails = page.getByRole("region", { name: "Договор T-01" });
  await contractDetails.getByRole("button", { name: "Новая версия", exact: true }).click();
  await contractDetails.getByLabel("Номер версии").fill("1");
  await contractDetails.getByLabel("Дата начала версии").fill("2026-01-01");
  await contractDetails.getByLabel("Источник версии").fill("Договор");
  await contractDetails.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await contractDetails.getByText("Версия 1", { exact: true }).waitFor();

  await button("Маршрут времени").click();
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  await button("Обновить оболочку").click();
  delayFirstCalendar = true;
  await button("Обновить время").click();
  await calendarStarted;
  assert.equal(calls.filter(call => call.sessionId === "first" && call.method === "time.calendar").length, 2);
  await button("Сменить сеанс").click();
  release();
  await client.waitFor();
  assert.equal(await client.inputValue(), "");
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  assert.equal(calls.filter(call => call.sessionId === "second" && call.method === "time.calendar").length, 1);
  assert.equal(calls.some(call => call.sessionId === "second" && call.input.kind === "signedFile"), false);
  await button("Маршрут клиентов").click();
  await client.selectOption("client");
  await contract.selectOption("contract");
  await profile.getByText("synthetic-account", { exact: true }).waitFor();
  assert.equal(await profile.getByText("Изменить настройки расчётов").count(), 0);
  await button("Отозвать доступ к реестру").click();
  await profile.waitFor({ state: "detached" });
  assert.equal(await client.count(), 0);
  assert.deepEqual(errors, []);
});
