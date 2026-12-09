// Client card: Jira connections and the project tracker fields, against the real Ledger server in the
// SDK test host. Jira and Credential Vault are synthetic; nothing leaves the process.
import "../support/no-network.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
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

const KEY = "alpha-key-0001";
const basic = "Basic YWxwaGFAZXhhbXBsZS50ZXN0OmFscGhhLWtleS0wMDAx";
const sites = {
  "https://alpha.atlassian.net": { authorization: basic, status: 0, projects: { AAA: "Проект Альфа", AAB: "Второй проект", AAD: "Четвёртый проект" } },
  "https://alpha2.atlassian.net": { authorization: basic, status: 0, projects: { AAA: "Проект Альфа" } },
};
const jiraRequests = [];
let searchGate = null;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const site = sites[url.origin];
  if (!url.hostname.endsWith(".atlassian.net")) return originalFetch(input, init);
  jiraRequests.push(url.origin + url.pathname);
  assert.equal(init.redirect, "error");
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  if (!site) throw new TypeError("fetch failed");
  if (site.status) return json({}, site.status);
  if (new Headers(init.headers).get("authorization") !== site.authorization) return json({}, 401);
  const keys = Object.keys(site.projects);
  if (url.pathname === "/rest/api/3/myself") return json({ accountId: "acc-alpha", displayName: "Синтетический Альфа" });
  const project = /^\/rest\/api\/3\/project\/([A-Z]+)$/.exec(url.pathname);
  if (project) return keys.includes(project[1]) ? json({ key: project[1] }) : json({}, 404);
  if (url.pathname === "/rest/api/3/project/search") {
    if (searchGate) await searchGate.promise;
    const startAt = Number(url.searchParams.get("startAt"));
    const values = keys.slice(startAt, startAt + 2).map(key => ({ key, name: site.projects[key] }));
    return json({ startAt, total: keys.length, isLast: startAt + 2 >= keys.length, values });
  }
  return json({}, 404);
};

const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
const secrets = new Map();
const vault = { down: false };
harness.sdk.stub("plugins.callRpc", ({ pluginId, method, input }) => {
  if (pluginId !== "makosh-credential-vault") throw new Error("Плагин недоступен в тесте.");
  if (vault.down) throw new Error("Credential Vault: locked");
  if (method === "experimental_get") return { secret: secrets.get(input.ref) ?? null };
  if (method === "experimental_put") { secrets.set(input.ref, input.secret); return { stored: true }; }
  if (method === "experimental_remove") return { removed: secrets.delete(input.ref) };
  throw new Error(method);
});
const credential = "A".repeat(43);
// The plugin's own environment only, never the live plugin's from the shell.
const endEnv = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update(credential).digest("hex") });
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const responses = [];
try {
  await plugin(bb);
  const unlocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: "{}",
  });
  const { token } = await unlocked.json();
  const call = (method, input) => harness.behavior.callRpc(method, { ...input, token });
  await call("registry.add", { kind: "business", id: "biz", name: "Учебный предприниматель", timeZone: "UTC" });
  await call("registry.add", { kind: "client", id: "alpha", businessId: "biz", name: "Клиент Альфа" });
  await call("registry.add", { kind: "client", id: "beta", businessId: "biz", name: "Клиент Бета" });
  await call("registry.add", { kind: "project", id: "pa", clientId: "alpha", name: "Альфа", jiraInstance: "alpha-jira", jiraProjectKey: "AAA" });
  await call("jira.connection.save", { connection: { kind: "jiraConnection", id: "beta-jira", clientId: "beta", instance: "beta-jira",
    origin: "https://beta.atlassian.net", email: "beta@example.test" } });
  const project = async () => (await call("registry.list", { kind: "project" })).items.find(item => item.id === "pa");

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("ledgerRpc", async (method, input) => {
    try {
      const result = await call(method, input);
      responses.push(result);
      return result;
    } catch (error) {
      responses.push(String(error.message));
      throw new Error(error.message);
    }
  });
  const css = bundle.outputFiles.find(file => file.path.endsWith(".css")).text;
  const js = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
  await page.route("https://ledger-jira.test/", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${js}</script></html>`,
  }));
  await page.goto("https://ledger-jira.test/");
  const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
  const select = name => page.getByRole("combobox", { name, exact: true });
  const card = page.getByRole("region", { name: "Подключения Jira" });
  const connection = name => card.getByRole("group", { name: `Подключение ${name}` });

  await select("Клиент").selectOption("alpha");
  await card.getByText("У клиента нет подключений Jira.").waitFor();
  assert.equal(jiraRequests.length, 0);

  // A stored instance without a connection stays selected and is saved unchanged.
  await page.getByRole("button", { name: /^Изменить проект / }).click();
  assert.equal(await select("Подключение Jira").inputValue(), "alpha-jira");
  assert.deepEqual(await select("Подключение Jira").locator("option").allTextContents(), ["Без трекера", "alpha-jira — не подключено"]);
  await page.getByText("Подключение «alpha-jira» не создано: ключ проекта вводится вручную.").waitFor();
  assert.equal(await page.getByLabel("Проект в Jira", { exact: true }).inputValue(), "AAA");
  await page.getByLabel("Название", { exact: true }).fill("Альфа переименованный");
  await button("Сохранить проект").click();
  await button("Сохранить проект").waitFor({ state: "detached" });
  assert.deepEqual(await project(), { kind: "project", id: "pa", clientId: "alpha", name: "Альфа переименованный",
    jiraInstance: "alpha-jira", jiraProjectKey: "AAA" });
  console.log("PASS Chromium · проект с неподключённым инстансом сохраняет инстанс и ключ");

  // Add a connection: the instance is suggested from the client's projects; the key field is a password field.
  await button("Добавить подключение").click();
  assert.equal(await page.getByLabel("Имя инстанса", { exact: true }).inputValue(), "alpha-jira");
  const instanceField = page.getByLabel("Имя инстанса", { exact: true });
  await instanceField.fill("ITQ Jira");
  await page.getByLabel("Адрес Jira", { exact: true }).fill("https://alpha.atlassian.net");
  await page.getByLabel("Почта учётной записи Atlassian", { exact: true }).fill("alpha@example.test");
  await page.getByLabel("Ключ API Atlassian", { exact: true }).fill(KEY);
  await button("Добавить подключение Jira").click();
  await page.getByRole("alert").filter({ hasText: "Имя инстанса Jira: латинские буквы, цифры и знаки _ . : -, без пробелов, до 128 символов." }).waitFor();
  assert.equal(await instanceField.getAttribute("aria-invalid"), "true");
  await instanceField.fill("alpha-jira");
  console.log("PASS Chromium · имя инстанса с пробелом отклонено у поля");
  const keyField = page.getByLabel("Ключ API Atlassian", { exact: true });
  assert.equal(await keyField.getAttribute("type"), "password");
  await page.getByLabel("Адрес Jira", { exact: true }).fill("https://Alpha.Atlassian.NET/");
  await page.getByLabel("Почта учётной записи Atlassian", { exact: true }).fill("alpha@example.test");
  await keyField.fill(KEY);
  await button("Добавить подключение Jira").click();
  await page.getByText("Подключение добавлено.").waitFor();
  await connection("alpha-jira").getByText("не проверено").waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  assert.deepEqual([...secrets.values()], [KEY]);

  await button("Проверить подключение", connection("alpha-jira")).click();
  await connection("alpha-jira").getByText("Учётная запись Jira: Синтетический Альфа. Статус: подключено.").waitFor();
  await connection("alpha-jira").getByText("AAA — доступен").waitFor();
  await connection("alpha-jira").locator(".lw-badge", { hasText: "подключено" }).waitFor();
  console.log("PASS Chromium · подключение добавлено и проверено");

  // The project form lists the Jira projects (two pages) and saves the chosen key; a key typed while
  // the list loads survives the switch to the list.
  let release;
  searchGate = { promise: new Promise(resolve => { release = resolve; }) };
  await page.getByRole("button", { name: /^Изменить проект / }).click();
  await page.getByText("Загружается список проектов Jira…").waitFor();
  await page.getByLabel("Проект в Jira", { exact: true }).fill("AAB");
  release();
  searchGate = null;
  assert.deepEqual(await select("Подключение Jira").locator("option").allTextContents(),
    ["Без трекера", "alpha-jira — alpha.atlassian.net"]);
  const jiraProject = select("Проект в Jira");
  await jiraProject.locator("option", { hasText: "AAD — Четвёртый проект" }).waitFor({ state: "attached" });
  assert.deepEqual(await jiraProject.locator("option").allTextContents(),
    ["Выберите проект Jira", "AAA — Проект Альфа", "AAB — Второй проект", "AAD — Четвёртый проект"]);
  assert.equal(await jiraProject.inputValue(), "AAB");
  await button("Сохранить проект").click();
  await button("Сохранить проект").waitFor({ state: "detached" });
  assert.equal((await project()).jiraProjectKey, "AAB");
  console.log("PASS Chromium · список проектов Jira с двух страниц, выбранный ключ сохранён");

  // Jira refuses: manual key with the reason; the stored key stays.
  sites["https://alpha.atlassian.net"].status = 503;
  await page.getByRole("button", { name: /^Изменить проект / }).click();
  await page.getByText("Список проектов Jira недоступен: Jira не отвечает. Введите ключ вручную.").waitFor();
  assert.equal(await page.getByLabel("Проект в Jira", { exact: true }).inputValue(), "AAB");
  await button("Сохранить проект").click();
  await button("Сохранить проект").waitFor({ state: "detached" });
  assert.equal((await project()).jiraProjectKey, "AAB");
  sites["https://alpha.atlassian.net"].status = 0;
  console.log("PASS Chromium · отказ Jira: ручной ввод, причина, сохранённый ключ не потерян");

  // Wrong key: the check names the refusal.
  sites["https://alpha.atlassian.net"].authorization = "Basic другой";
  await button("Проверить подключение", connection("alpha-jira")).click();
  await connection("alpha-jira").getByText("Статус: Jira не приняла почту и ключ.").waitFor();
  sites["https://alpha.atlassian.net"].authorization = basic;
  console.log("PASS Chromium · отказ Jira при проверке назван");

  async function layout(width, theme) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(theme => {
      document.documentElement.classList.toggle("dark", theme === "dark");
      document.documentElement.style.colorScheme = theme;
    }, theme);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} ${theme}`);
    for (const control of await page.locator(".lw-jira input, .lw-jira button, form select, form input").all()) {
      assert.equal(await control.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
      }), true, `${width} ${theme}`);
    }
  }

  // Edit the address without a key, then check layout and keyboard order in both themes and widths.
  await button("Изменить", connection("alpha-jira")).click();
  const editKey = page.getByLabel("Ключ API Atlassian", { exact: true });
  assert.equal(await editKey.getAttribute("type"), "password");
  assert.equal(await editKey.inputValue(), "");
  await page.getByText("Оставьте поле пустым, чтобы сохранить прежний ключ.").waitFor();
  await page.getByRole("button", { name: /^Изменить проект / }).click();
  await page.addStyleTag({ content: `
    :root { --background: #f7f7f7; --card: #fff; --foreground: #202020; }
    :root.dark { --background: #101010; --card: #121212; --foreground: #ededed; }
  ` });
  for (const width of [1440, 390]) {
    for (const theme of ["light", "dark"]) {
      await layout(width, theme);
      const form = page.locator("form").filter({ has: button("Сохранить проект") });
      const fields = form.locator("input, select");
      assert.deepEqual(await fields.evaluateAll(nodes => nodes.map(node => node.labels[0].firstChild.textContent.trim())),
        ["Название", "Подключение Jira", "Проект в Jira"]);
      await fields.first().focus();
      for (let index = 1; index < 3; index++) {
        await page.keyboard.press("Tab");
        assert.ok(await fields.nth(index).evaluate(node => node === document.activeElement && node.matches(":focus-visible")), `Tab ${index}`);
      }
      await page.keyboard.press("Tab");
      assert.ok(await button("Сохранить проект").evaluate(node => node === document.activeElement));
      if (process.env.LEDGER_WORK_CAPTURE) {
        await page.screenshot({ fullPage: true, path: resolve(process.env.LEDGER_WORK_CAPTURE, `jira-card-${width}-${theme}.png`) });
      }
      console.log(`PASS Chromium · ${width}px · ${theme} · карточка клиента и форма проекта помещаются, Tab по порядку`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // The project form opens in place of the client card; leaving it brings the card and its connections back.
  assert.equal(await card.count(), 0, "Форма проекта на месте карточки");
  await button("Отменить").click();
  await button("Изменить", connection("alpha-jira")).click();

  vault.down = true;
  await page.getByLabel("Ключ API Atlassian", { exact: true }).fill("alpha-key-0009");
  await button("Сохранить подключение").click();
  await page.getByRole("alert").filter({ hasText: "Подключение сохранено, но ключ не записан: хранилище ключей недоступно. Откройте «Изменить» и введите ключ ещё раз." }).waitFor();
  await button("Сохранить подключение").waitFor();
  assert.equal(await page.getByLabel("Ключ API Atlassian", { exact: true }).inputValue(), "");
  vault.down = false;
  console.log("PASS Chromium · сбой записи ключа: форма остаётся в режиме правки с объяснением");
  await page.getByLabel("Адрес Jira", { exact: true }).fill("https://alpha2.atlassian.net");
  await button("Сохранить подключение").click();
  await page.getByText("Подключение сохранено.").waitFor();
  assert.deepEqual([...secrets.values()], [KEY]);
  await connection("alpha-jira").getByText("alpha2.atlassian.net · alpha@example.test").waitFor();
  await button("Проверить подключение", connection("alpha-jira")).click();
  await connection("alpha-jira").getByText("Учётная запись Jira: Синтетический Альфа. Статус: нет доступа к проекту AAB.").waitFor();
  await connection("alpha-jira").getByText("AAB — нет доступа").waitFor();
  await connection("alpha-jira").locator(".lw-badge", { hasText: "нет доступа к проекту AAB" }).waitFor();
  console.log("PASS Chromium · адрес изменён без ввода ключа, ключ прежний; недоступный проект назван");

  // "Без трекера" clears both fields.
  await page.getByRole("button", { name: /^Изменить проект / }).click();
  await select("Подключение Jira").selectOption("");
  assert.equal(await page.getByLabel("Проект в Jira", { exact: true }).count(), 0);
  await button("Сохранить проект").click();
  await button("Сохранить проект").waitFor({ state: "detached" });
  assert.deepEqual(await project(), { kind: "project", id: "pa", clientId: "alpha", name: "Альфа переименованный" });
  console.log("PASS Chromium · «Без трекера» снимает инстанс и ключ");

  await button("Отключить", connection("alpha-jira")).click();
  await connection("alpha-jira").locator(".lw-badge", { hasText: "отключено" }).waitFor();
  assert.equal(secrets.size, 0);
  await button("Включить", connection("alpha-jira")).waitFor();
  console.log("PASS Chromium · подключение отключено, ключ удалён из хранилища");

  const seen = JSON.stringify(responses) + JSON.stringify(harness.inspection.logEntries)
    + await page.evaluate(() => document.documentElement.outerHTML);
  assert.equal(seen.includes(KEY), false);
  assert.deepEqual(errors, []);
  console.log("PASS Chromium · ключ не возвращается в ответах, журнале и странице");
} finally {
  await browser.close();
  await harness.lifecycle.dispose();
  endEnv();
  globalThis.fetch = originalFetch;
}
