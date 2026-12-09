import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import plugin from "../../server.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const require = createRequire(import.meta.url);
const { build } = require(resolve(process.env.ESBUILD));
const { chromium } = require(resolve(process.env.PLAYWRIGHT_CORE));
const modules = process.env.LEDGER_TEST_MODULES.split(":");
const bundle = await build({
  entryPoints: [resolve(here, "route.jsx")], bundle: true, jsx: "automatic", write: false, outdir: "out", platform: "browser",
  nodePaths: modules,
  alias: { react: resolve(modules[0], "react"), "react-dom": resolve(modules[0], "react-dom") },
});
const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const credential = "A".repeat(43);
// The plugin's own environment only, never the live plugin's from the shell.
const endEnv = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update(credential).digest("hex") });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  await plugin(bb);
  const unlocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: "{}",
  });
  assert.equal(unlocked.status, 200);
  const { token } = await unlocked.json();
  const call = (method, input) => harness.behavior.callRpc(method, { ...input, token });
  for (const [id, name, contour] of [
    ["independent", "Учебный предприниматель", "autonomo"],
    ["employee", "Учебный трудовой доход", "employment"],
  ]) {
    await call("registry.add", { kind: "business", id, name, timeZone: "UTC" });
    await call("registry.add", { kind: "client", id, businessId: id, name });
    await call("registry.add", { kind: "contract", id, clientId: id, reference: name });
    await call("registry.setSettlement", { contractId: id, clientId: id, contour, accountId: id, currency: "EUR" });
  }
  harness.sdk.stub("plugins.callRpc", ({ pluginId, method }) => {
    if (pluginId !== "makosh-credential-vault") throw new Error("Плагин недоступен в тесте.");
    if (method === "experimental_get") return { secret: null };
    if (method === "experimental_remove") return { removed: false };
    throw new Error(method);
  });
  await call("jira.connection.save", { connection: { kind: "jiraConnection", id: "independent-jira", clientId: "independent",
    instance: "independent-jira", origin: "https://independent.atlassian.net", email: "owner@example.test" } });
  bb.storage.database().prepare("UPDATE ledger_registry_records SET body=? WHERE kind='business' AND id='employee'")
    .run(JSON.stringify({ kind: "business", id: "employee", name: "Учебный трудовой доход", timeZone: "Mars/Olympus" }));
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  const writes = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("settingsRpc", async (method, input) => {
    assert.equal(z.json().safeParse(input).success, true, method);
    if (method === "registry.update") writes.push(input);
    return call(method, input);
  });
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  await page.route("https://ledger-settings.test/", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${js}</script></html>`,
  }));
  await page.goto("https://ledger-settings.test/");
  const own = page.getByRole("region", { name: /Учебный предприниматель.*autónomo/ });
  const employment = page.getByRole("region", { name: /Учебный трудовой доход.*Трудовой/ });
  const zone = own.getByLabel("Часовой пояс учёта времени", { exact: true });
  const save = section => section.getByRole("button", { name: "Сохранить предпринимателя" });
  await zone.waitFor();
  await employment.waitFor();
  assert.equal(await employment.getByLabel("Часовой пояс учёта времени", { exact: true }).count(), 0);
  assert.equal(await zone.evaluate(input => [...input.list.options].some(option => option.value === "Europe/Madrid")), true);
  await own.getByText("Изменение вступит в силу после перезапуска плагина.").waitFor();
  await own.getByText("Смена пояса меняет дни перенесённых списаний на границе суток, если у списания известно время начала; остальные остаются в днях московского времени.").waitFor();
  await zone.clear();
  await zone.pressSequentially("Mars/Olympus");
  await save(own).click();
  await own.getByRole("alert").waitFor();
  assert.equal(await zone.getAttribute("aria-invalid"), "true");
  assert.equal(writes.length, 0);
  await zone.fill("Europe/Madrid");
  for (const [label, value] of [
    ["Налоговый номер", "SYN-01"], ["Адрес", "Учебный адрес"], ["Банк", "Учебный банк"],
  ]) await own.getByRole("textbox", { name: label, exact: true }).fill(value);
  await save(own).click();
  await own.getByText("Запись сохранена.").waitFor();
  await employment.getByRole("textbox", { name: "Банк", exact: true }).fill("Банк трудового контура");
  await save(employment).click();
  await employment.getByText("Запись сохранена.").waitFor();
  assert.deepEqual(writes.map(input => input.expected), [
    { kind: "business", id: "independent", name: "Учебный предприниматель", timeZone: "UTC" },
    { kind: "business", id: "employee", name: "Учебный трудовой доход", timeZone: "Mars/Olympus" },
  ]);
  assert.deepEqual(writes.map(input => input.record), [
    { kind: "business", id: "independent", name: "Учебный предприниматель", taxId: "SYN-01", address: "Учебный адрес",
      bankName: "Учебный банк", timeZone: "Europe/Madrid" },
    { kind: "business", id: "employee", name: "Учебный трудовой доход", bankName: "Банк трудового контура", timeZone: "Mars/Olympus" },
  ]);
  await page.reload();
  await zone.waitFor();
  for (const [label, value] of [
    ["Налоговый номер", "SYN-01"], ["Адрес", "Учебный адрес"], ["Банк", "Учебный банк"],
  ]) assert.equal(await own.getByRole("textbox", { name: label, exact: true }).inputValue(), value);
  assert.equal(await zone.inputValue(), "Europe/Madrid");
  assert.equal(await employment.getByRole("textbox", { name: "Банк", exact: true }).inputValue(), "Банк трудового контура");
  const jira = page.getByRole("region", { name: "Подключения Jira" });
  await jira.getByText("Адрес, почта и ключ API вводятся в карточке клиента на экране «Клиенты». Ключ хранится в Credential Vault.").waitFor();
  // The connections are a table: client, instance, address, state and the way to the client card.
  const connections = jira.getByRole("table", { name: "Подключения Jira" });
  assert.deepEqual(await connections.locator("thead th").allTextContents(), ["Клиент", "Инстанс", "Адрес", "Состояние", "Действия"]);
  assert.deepEqual(await connections.locator("tbody tr").first().locator("td").evaluateAll(cells => cells.slice(0, 4).map(cell => cell.textContent)),
    ["Учебный предприниматель", "independent-jira", "independent.atlassian.net", "ключ не задан"]);
  // Sections: access, businesses, Jira, server variables.
  assert.deepEqual(await page.locator(".ledger-settings-section > h2").allTextContents(), ["Доступ", "Предприниматели", "Подключения Jira"]);
  assert.equal(await jira.locator("input, select, textarea").count(), 0);
  await jira.getByRole("button", { name: "Открыть карточку клиента «Учебный предприниматель»" }).click();
  assert.deepEqual(await page.evaluate(() => window.openedClients), [["independent", "Учебный предприниматель"]]);
  const variables = page.locator("details").filter({ hasText: "Серверные переменные" });
  assert.equal(await variables.evaluate(details => details.open), false);
  await variables.locator("summary").click();
  await variables.getByText("LEDGER_AUTONAME_CONFIG", { exact: true }).waitFor({ state: "visible" });
  await variables.getByText(/Блок jira в нём — запасной путь/).waitFor({ state: "visible" });
  await variables.locator("summary").click();
  await page.addStyleTag({ content: `
    :root { --background: #f7f7f7; --card: #fff; --foreground: #202020; }
    :root.dark { --background: #101010; --card: #121212; --foreground: #ededed; }
  ` });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(theme => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        document.documentElement.style.colorScheme = theme;
      }, theme);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await jira.evaluate(card => { const rect = card.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; }), true);
      assert.equal(await own.evaluate(card => getComputedStyle(card).backgroundColor),
        theme === "dark" ? "rgb(18, 18, 18)" : "rgb(255, 255, 255)");
      assert.equal(await zone.evaluate(input => {
        const rect = input.getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
      }), true);
      console.log(`PASS Chromium · ${width}px · ${theme} · обе формы помещаются`);
    }
  }
  const bank = own.getByRole("textbox", { name: "Банк", exact: true });
  await bank.fill("Мой новый банк");
  await call("registry.update", { ...writes[0].record, address: "Новый адрес из другого окна" });
  await employment.getByRole("textbox", { name: "Банк", exact: true }).fill("Ещё один банк");
  await save(employment).click();
  await employment.getByText("Запись сохранена.").waitFor();
  await save(own).click();
  await own.getByRole("alert").filter({ hasText: "Запись изменилась" }).waitFor();
  assert.equal(await bank.inputValue(), "Мой новый банк");
  const persisted = await call("registry.list", { kind: "business" });
  assert.equal(persisted.items.find(item => item.id === "independent").address, "Новый адрес из другого окна");
  assert.deepEqual(errors, []);
  console.log("PASS Chromium · подсказки, ошибка у поля, сохранение двух контуров, перезагрузка, серверные переменные");
} finally {
  await browser.close();
  await harness.lifecycle.dispose();
  endEnv();
}
