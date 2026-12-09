import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";

const require = createRequire(import.meta.url);
const modules = resolve(process.env.UI_NODE_MODULES);
const { build } = require(resolve(modules, "esbuild"));
const { chromium } = require(resolve(modules, "playwright-core"));
const bundle = await build({
  entryPoints: [fileURLToPath(new URL("./route.jsx", import.meta.url))],
  alias: { react: resolve(modules, "react"), "react-dom": resolve(modules, "react-dom") },
  bundle: true, jsx: "automatic", format: "esm", write: false, outdir: ".",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const owner = { id: "owner", role: "owner" };
let actor = owner;
registerRegistryRoutes(bb, () => actor);
const call = (method, input) => harness.behavior.callRpc("registry." + method, input);
const add = input => call("add", input);

try {
  await add({ kind: "business", id: "business", name: "Проверочный реестр" });
  await add({ kind: "client", id: "employee", businessId: "business", name: "Клиент по трудовому договору" });
  await add({ kind: "client", id: "freelancer", businessId: "business", name: "Клиент autónomo" });
  await add({ kind: "client", id: "unset", businessId: "business", name: "Клиент без настройки" });
  await add({ kind: "client", id: "no-contract", businessId: "business", name: "Клиент без договора" });
  await add({ kind: "contract", id: "employment", clientId: "employee", reference: "Договор Т-01" });
  await add({ kind: "contract", id: "services", clientId: "freelancer", reference: "Договор А-01" });
  await add({ kind: "contract", id: "services-next", clientId: "freelancer", reference: "Договор А-02" });
  await add({ kind: "contract", id: "unconfigured", clientId: "unset", reference: "Договор Н-01" });
  await call("setSettlement", {
    clientId: "employee", contractId: "employment", contour: "employment", currency: "RUB", accountId: "Т‑Банк",
  });
  await call("setSettlement", {
    clientId: "freelancer", contractId: "services", contour: "autonomo", currency: "EUR", accountId: "BBVA",
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROME });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      let pauseEmployment = false;
      const started = Promise.withResolvers();
      const resume = Promise.withResolvers();
      const writing = Promise.withResolvers();
      const resumeWrite = Promise.withResolvers();
      const calls = [];
      await page.exposeFunction("registry", async (method, input) => {
        calls.push([method, input]);
        if (pauseEmployment && method === "settlementForContract" && input.clientId === "employee") {
          started.resolve();
          await resume.promise;
        }
        if (method === "setSettlement" && input.accountId === "BBVA-2") {
          writing.resolve();
          await resumeWrite.promise;
        }
        try {
          return { value: await call(method, input) };
        } catch (error) {
          return { error: { code: error.code, message: error.message } };
        }
      });
      const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
      const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
      await page.route("https://ledger.test/**", route => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/stand.js") return route.fulfill({ contentType: "text/javascript", body: js });
        if (path === "/stand.css") return route.fulfill({ contentType: "text/css", body: css });
        return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="ru"><meta charset="utf-8"><link rel="stylesheet" href="/stand.css"><div id="root"></div><script type="module" src="/stand.js"></script></html>' });
      });
      await page.goto("https://ledger.test/");
      const client = page.getByRole("combobox", { name: "Клиент", exact: true });
      const profile = page.getByRole("region", { name: "Расчёты по договору" });
      const shown = value => profile.getByText(value, { exact: true }).and(page.locator(":not(option)")).waitFor();
      const absent = async value => assert.equal(await profile.getByText(value, { exact: true }).count(), 0, value);

      try {
        await client.selectOption("employee");
      } catch (error) {
        throw new Error(`Карточка не открылась: ${errors.join(" | ") || await page.locator("body").innerText()}`, { cause: error });
      }
      await shown("Договор Т-01");
      await shown("Трудовой договор");
      await shown("RUB");
      await shown("Т‑Банк");

      await client.selectOption("freelancer");
      await shown("Выберите применимый договор.");
      const contract = profile.getByRole("combobox", { name: "Договор", exact: true });
      assert.deepEqual(await contract.locator("option").evaluateAll(items => items.map(item => item.value)),
        ["", "services", "services-next"]);
      await contract.selectOption("services");
      await shown("Autónomo");
      await shown("EUR");
      await shown("BBVA");
      await absent("RUB");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `Горизонтальная прокрутка при ширине ${width}px`);
      if (process.env.LEDGER_SCREENSHOT_DIR) {
        await page.screenshot({ path: resolve(process.env.LEDGER_SCREENSHOT_DIR, `accounting-profile-${width}.png`) });
      }

      await contract.selectOption("services-next");
      await shown("Расчёты по этому договору не настроены.");
      await absent("BBVA");
      await client.selectOption("unset");
      await shown("Договор Н-01");
      await shown("Расчёты по этому договору не настроены.");
      await absent("EUR");
      await client.selectOption("no-contract");
      await shown("У клиента пока нет договоров.");

      pauseEmployment = true;
      await client.selectOption("employee");
      await profile.getByRole("status").getByText("Загружаются настройки расчётов…").waitFor();
      await started.promise;
      await client.selectOption("freelancer");
      await contract.selectOption("services");
      await shown("BBVA");
      await page.evaluate(() => {
        window.employmentReturned = new Promise(resolve => {
          window.addEventListener("settlementForContract", event => {
            if (event.detail === "employment") requestAnimationFrame(() => requestAnimationFrame(resolve));
          });
        });
      });
      resume.resolve();
      await page.evaluate(() => window.employmentReturned);
      await absent("Т‑Банк");
      await shown("BBVA");
      pauseEmployment = false;

      const edit = profile.getByText("Изменить настройки расчётов", { exact: true });
      const contour = profile.getByRole("combobox", { name: "Вид учёта" });
      const currency = profile.getByRole("textbox", { name: "Валюта расчётов" });
      const account = profile.getByRole("textbox", { name: "Расчётный счёт" });
      const save = profile.getByRole("button", { name: "Сохранить настройки расчётов" });
      const alert = profile.getByRole("alert");
      await edit.click();
      assert.equal(await account.inputValue(), "BBVA");
      await account.fill("Т‑Банк");
      await save.click();
      await alert.waitFor();
      assert.equal(await alert.innerText(), "Расчётный счёт уже связан с другим договором.");
      await shown("BBVA");
      assert.equal(await account.inputValue(), "Т‑Банк");

      await account.fill("BBVA-2");
      await save.click();
      await writing.promise;
      assert.equal(await save.isDisabled(), true);
      await client.selectOption("employee");
      await shown("Т‑Банк");
      await page.evaluate(() => {
        window.writeReturned = new Promise(resolve => {
          window.addEventListener("setSettlement", () => requestAnimationFrame(() => requestAnimationFrame(resolve)), { once: true });
        });
      });
      resumeWrite.resolve();
      await page.evaluate(() => window.writeReturned);
      await absent("BBVA-2");
      await absent("Настройки расчётов сохранены.");
      await shown("Т‑Банк");

      await client.selectOption("freelancer");
      await contract.selectOption("services");
      await shown("BBVA-2");
      await edit.click();
      assert.equal(await account.inputValue(), "BBVA-2");
      await contour.selectOption("employment");
      await currency.fill("USD");
      await account.fill("BBVA");
      const beforeSave = calls.length;
      await save.click();
      await shown("Настройки расчётов сохранены.");
      await shown("USD");
      assert.deepEqual(calls.slice(beforeSave), [
        ["setSettlement", { clientId: "freelancer", contractId: "services", contour: "employment", currency: "USD", accountId: "BBVA" }],
        ["settlementForContract", { clientId: "freelancer", contractId: "services" }],
      ]);
      await contour.selectOption("autonomo");
      await currency.fill("EUR");
      await save.click();
      await shown("EUR");
      await shown("BBVA");
      if (process.env.LEDGER_SCREENSHOT_DIR) {
        await page.screenshot({ path: resolve(process.env.LEDGER_SCREENSHOT_DIR, `accounting-profile-edit-${width}.png`) });
      }

      actor = null;
      await client.selectOption("employee");
      await alert.waitFor();
      assert.equal(await alert.innerText(), "Недостаточно прав для этой операции.");
      await absent("Т‑Банк");
      actor = owner;
      await page.goto("https://ledger.test/?readonly");
      await client.selectOption("employee");
      await shown("Т‑Банк");
      assert.equal(await edit.count(), 0);

      assert.deepEqual(errors, []);
      await page.close();
      console.log(`PASS ${width}px: RUB/Т‑Банк, EUR/BBVA, запись и повторное чтение, конфликт счёта, смена клиента при сохранении, повторное открытие, режим чтения`);
    }
  } finally {
    await browser.close();
  }
} finally {
  await harness.lifecycle.dispose();
}
