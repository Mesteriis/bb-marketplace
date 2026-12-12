// Context bar against the RPC log: which month, contract and project each screen asks for.
// Run with the native-workspace stand variables (see tests/native-workspace/README.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, settingsPath, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

async function seed(rpc, token, timeZone) {
  const add = record => rpc("registry.add", { token, ...record });
  await add({ kind: "business", id: "biz", name: "Компания проверки", ...(timeZone ? { timeZone } : {}) });
  await add({ kind: "client", id: "ca", businessId: "biz", name: "Клиент А" });
  await add({ kind: "contract", id: "a1", clientId: "ca", reference: "Договор А1" });
  await add({ kind: "contract", id: "a2", clientId: "ca", reference: "Договор А2" });
  await add({ kind: "project", id: "pa1", clientId: "ca", name: "Проект А1" });
  await add({ kind: "project", id: "pa2", clientId: "ca", name: "Проект А2" });
  for (const [contractId, accountId] of [["a1", "Счёт А1"], ["a2", "Счёт А2"]]) {
    await rpc("registry.setSettlement", { token, clientId: "ca", contractId, contour: "autonomo", currency: "EUR", accountId });
  }
  await add({ kind: "client", id: "ce", businessId: "biz", name: "Работодатель" });
  await add({ kind: "contract", id: "e1", clientId: "ce", reference: "Зарплата" });
  await rpc("registry.setSettlement", { token, clientId: "ce", contractId: "e1", contour: "employment", currency: "RUB", accountId: "Зарплатный счёт" });
  await add({ kind: "client", id: "cn", businessId: "biz", name: "Клиент без договора" });
  await add({ kind: "project", id: "pn", clientId: "cn", name: "Проект Н" });
}

async function enter(page) {
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

function helpers(page, calls) {
  const bar = page.getByRole("region", { name: "Контекст расчётов" });
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  return {
    bar,
    client: bar.getByRole("combobox", { name: "Клиент", exact: true }),
    contract: bar.getByRole("combobox", { name: "Договор", exact: true }),
    project: bar.getByRole("combobox", { name: "Проект", exact: true }),
    go: async section => {
      await openSection(page, section);
      await sectionShown(page, section);
    },
    path: path => page.evaluate(next => {
      history.pushState(null, "", next);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, path),
    log: method => calls.log.filter(call => call.method === method).map(call => call.input),
    /** Wait until a call with exactly this input is in the log. */
    asked: async (method, input) => {
      const wanted = JSON.stringify(input);
      for (let tries = 0; tries < 50; tries++) {
        if (calls.log.some(call => call.method === method && JSON.stringify(call.input) === wanted)) return;
        await page.waitForTimeout(100);
      }
      assert.fail(`${method} ${wanted} не запрошен; было: ${JSON.stringify(calls.log.filter(call => call.method === method).map(call => call.input))}`);
    },
  };
}

test("строка контекста: два договора, клиент без договора, все клиенты, возврат из настроек", { timeout: 120_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z" }, `${workspacePath}/month`);
  await enter(page);
  const { bar, client, contract, project, go, path, log, asked } = helpers(page, calls);

  // The only autónomo client is chosen; with two contracts the contract waits for the owner.
  await page.waitForFunction(() => document.querySelector('[aria-label="Контекст расчётов"] select')?.value === "ca");
  assert.equal(await contract.inputValue(), "");
  assert.deepEqual(await contract.locator("option").allTextContents(), ["Выберите договор", "Договор А1", "Договор А2"]);
  await go("Закрытие месяца");
  await page.getByText("Выберите клиента и договор.", { exact: true }).waitFor();
  assert.deepEqual(log("workspace.monthChecks"), []);
  await contract.selectOption("a2");
  await bar.getByText("Счёт А2 · EUR", { exact: true }).waitFor();
  // Read-only values are a term and its definition.
  assert.deepEqual(await bar.locator("dl").evaluateAll(lists => lists.map(list =>
    [list.querySelector("dt")?.textContent, list.querySelector("dd")?.textContent])), [["Счёт", "Счёт А2 · EUR"], ["Контур", "Autónomo"]]);
  await asked("workspace.monthChecks", { month: "2026-11", contractId: "a2" });
  await asked("workspace.reporting", { clientId: "ca", contractId: "a2" });

  // A client without a contract: its only project is chosen and «Все проекты» is not offered.
  await client.selectOption("cn");
  assert.equal(await contract.count(), 0);
  assert.equal(await project.inputValue(), "pn");
  assert.deepEqual(await project.locator("option").allTextContents(), ["Проект Н"]);
  await go("Расходы и компенсации");
  // One read of every expense with its marks; the context's project opens as the chosen tab among the client's ones.
  await asked("expenses.compensationLedger", { year: 2026 });
  const tabs = page.locator("#body").getByRole("tablist", { name: "Виды расходов" });
  const selectedTab = () => tabs.getByRole("tab", { selected: true }).textContent();
  await tabs.waitFor();
  assert.deepEqual(await tabs.getByRole("tab").allTextContents(), ["Все", "Проект Н"]);
  assert.equal(await selectedTab(), "Проект Н");

  // All clients: every project is a tab and «Все» is chosen.
  await client.selectOption("");
  assert.equal(await project.inputValue(), "");
  assert.deepEqual(await project.locator("option").allTextContents(),
    ["Выберите проект", "Проект А1 · Клиент А", "Проект А2 · Клиент А", "Проект Н · Клиент без договора"]);
  await page.waitForFunction(() => [...document.querySelectorAll("#body [role=tab]")].length === 5);
  assert.deepEqual(await tabs.getByRole("tab").allTextContents(), ["Все", "Общие", "Проект А1", "Проект А2", "Проект Н"]);
  assert.equal(await selectedTab(), "Все");
  assert.equal(log("expense_list").length, 0, "Экран расходов читает книгу трат, а не списки проектов");
  // Choosing a project chooses its client and its tab.
  await project.selectOption("pa2");
  assert.equal(await client.inputValue(), "ca");
  await page.waitForFunction(() => document.querySelector("#body [role=tab][aria-selected=true]")?.textContent === "Проект А2");

  // The owner's «Все клиенты» survives a trip to the settings.
  await client.selectOption("");
  await path(settingsPath);
  await page.getByRole("heading", { name: "Конфигурация Ledger" }).waitFor();
  await path(`${workspacePath}/month`);
  await sectionShown(page, "Месяц договора");
  await bar.waitFor();
  await page.waitForTimeout(500);
  assert.equal(await client.inputValue(), "");

  // The bar read the settlements once for the session: one call per contract.
  assert.deepEqual(log("registry.settlementForContract").map(input => input.contractId).sort(), ["a1", "a2", "e1"]);
  assert.deepEqual(errors, []);
});

test("сбой расчётов одного договора не лишает строку клиентов и месяца", { timeout: 60_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z",
    fail: (method, input) => method === "registry.settlementForContract" && input.contractId === "a2"
      ? { code: "unavailable", message: "Синтетический сбой" } : undefined }, `${workspacePath}/month`);
  await enter(page);
  const { bar, client } = helpers(page, calls);
  await bar.getByText("Не удалось прочитать расчёты договора «Договор А2».", { exact: true }).waitFor();
  assert.deepEqual(await client.locator("option").allTextContents(), ["Все клиенты", "Клиент А", "Работодатель", "Клиент без договора"]);
  assert.equal(await bar.getByRole("group", { name: "Расчётный месяц" }).locator("output").textContent(), "Ноябрь 2026");
  assert.equal(await client.inputValue(), "ca");
  assert.deepEqual(errors, []);
});

test("правка реестра обновляет список клиентов строки", { timeout: 60_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z" }, `${workspacePath}/month`);
  await enter(page);
  const { client, go } = helpers(page, calls);
  await page.waitForFunction(() => document.querySelector('[aria-label="Контекст расчётов"] select')?.value === "ca");
  await go("Клиенты");
  await page.getByRole("button", { name: "Новый клиент", exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Сохранить клиента" }) });
  await form.getByRole("combobox", { name: "Предприниматель" }).selectOption("biz");
  await form.getByLabel("Название", { exact: true }).fill("Новый клиент проверки");
  await form.getByRole("button", { name: "Сохранить клиента" }).click();
  await client.locator("option", { hasText: "Новый клиент проверки" }).waitFor({ state: "attached" });
  assert.deepEqual(errors, []);
});

test("строки контекста нет там, где клиент и месяц ни на что не влияют: «ZenMoney»", { timeout: 90_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-20T10:00:00Z" });
  await enter(page);
  const { bar, go } = helpers(page, calls);
  await go("Банковские счета");
  await bar.waitFor();
  await go("ZenMoney");
  await page.locator("#body").getByRole("region", { name: "Состояние ZenMoney" }).waitFor();
  assert.equal(await bar.count(), 0, "строка контекста на «ZenMoney»");
  assert.equal(await page.locator("#body").getByRole("button", { name: /Декабрь|Ноябрь/u }).count(), 0, "переключатель месяца на «ZenMoney»");
  await go("Личные финансы");
  await bar.waitFor();
  assert.deepEqual(errors, []);
});

test("месяц по умолчанию — по часовому поясу реестра", { timeout: 90_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-30T12:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await seed(rpc, token);
  await post("/owner/revoke", token);
  // 30.11.2026 12:00 UTC is already 01.12.2026 in Kiritimati and still November in Moscow, the fallback zone.
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: "2026-11-30T12:00:00Z",
    respond: (method, value) => method === "workspace.registry" ? { ...value, timeZone: "Pacific/Kiritimati" } : value,
  }, `${workspacePath}/time`);
  await enter(page);
  const { bar, log } = helpers(page, calls);
  await page.getByRole("tablist", { name: "Время и встречи" }).waitFor();
  await bar.getByText("Декабрь 2026", { exact: true }).waitFor();
  await page.waitForTimeout(500);
  const anchors = log("time.calendar").map(input => input.anchor ?? "без даты");
  assert.ok(anchors.length > 0);
  assert.deepEqual(anchors.filter(anchor => anchor !== "2026-12-01" && anchor !== "без даты"), [], `Запросы календаря: ${anchors}`);
  assert.deepEqual(errors, []);
});
