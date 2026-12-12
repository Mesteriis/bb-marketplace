// «ZenMoney» against the real server and a synthetic ZenMoney (tests/zenmoney/fake.ts): keys, connection through the
// consent page and the return route, mapping by hint and by hand, sync, a duplicate with a statement, a change and a
// deletion, tag hints, and connecting again after a refused refresh. 1440, 1280 and 390 px, light and dark. Run with the
// native-workspace stand variables (tests/native-workspace/README.md). LEDGER_ZENMONEY_SHOTS saves screenshots there.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, workspacePath, openSection, sectionShown } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";
import { fakeVault } from "../jira/fake.ts";
import { createFakeZenmoney, fakeApp, seedFakeZenmoney, tx } from "../zenmoney/fake.ts";

const shots = process.env.LEDGER_ZENMONEY_SHOTS;
const allowedFontSizes = [11, 12, 13, 15, 20, 22];
const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

async function seed(call) {
  const bbva = await call("accounts.create", { bank: "BBVA", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const revolut = await call("accounts.create", { bank: "Revolut", holder: "Синтетический Владелец", country: "LT", purpose: "personal",
    kind: "current", currencies: ["EUR", "USD"], requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" } });
  const tbank = await call("accounts.create", { bank: "Т-Банк", holder: "Синтетический Владелец", country: "RU", purpose: "personal",
    kind: "current", currencies: ["RUB"], requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999",
      correspondentAccount: "30101810600000000999", inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } });
  const spare = await call("accounts.create", { bank: "Openbank", holder: "Синтетический Владелец", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES6000491500051234567892", bic: "OPENESMMXXX" } });
  const csv = ["id,date,amount,currency,description", "s1,2026-11-02,-12.50,EUR,MERCADONA SINTESIS",
    "s2,2026-11-10,-4.20,EUR,Café uno", "s3,2026-11-10,-4.20,EUR,Café dos"].join("\n");
  const plan = await call("accounts.previewImport", { id: bbva.id, format: "csv", content: csv });
  await call("accounts.applyImport", { id: bbva.id, format: "csv", content: csv, confirmation: plan.token });
  return { bbva: bbva.id, revolut: revolut.id, tbank: tbank.id, spare: spare.id };
}

test("ZenMoney: подключение, сопоставление, синхронизация, дубль, изменение и удаление, переподключение", { timeout: 240_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const zm = createFakeZenmoney();
  seedFakeZenmoney(zm);
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { bb, harness, post, rpc, unlock } = await setup(t);
  const vault = fakeVault(harness);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const ids = await seed(call);
  zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona", tag: ["tag-food"] });
  zm.transaction({ ...base, id: tx("2"), date: "2026-11-10", outcome: 4.2, payee: "Café", tag: ["tag-cafe"] });
  zm.transaction({ ...base, id: tx("3"), date: "2026-11-12", outcome: 30, payee: "Zara · карта 4111 1111 1111 1111" });
  zm.transaction({ ...base, id: tx("4"), date: "2026-11-14", outcome: 9, payee: "Farmacia" });
  zm.transaction({ ...base, id: tx("5"), date: "2026-11-15", income: 100, outcome: 100, incomeAccount: "zm-rev-eur" });
  zm.transaction({ ...base, id: tx("6"), date: "2026-11-16", outcome: 3.3, payee: "Kiosko", hold: true });
  zm.transaction({ ...base, id: tx("8"), date: "2026-02-30", outcome: 1, payee: "Сломанная запись" });
  zm.transaction({ ...base, id: tx("7"), date: "2026-11-17", incomeAccount: "zm-tb", outcomeAccount: "zm-tb", incomeInstrument: 2,
    outcomeInstrument: 2, outcome: 950.25, payee: "Shop", opOutcome: 10, opOutcomeInstrument: 1 });
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z",
    context: { permissions: ["clipboard-read", "clipboard-write"] } }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  async function openZenmoney() {
    await openSection(page, "Банковские счета");
    await sectionShown(page, "Банковские счета");
    await openSection(page, "ZenMoney");
    await sectionShown(page, "ZenMoney");
    await body.getByRole("region", { name: "Состояние ZenMoney" }).waitFor();
  }
  const tab = name => body.getByRole("tab", { name: new RegExp(`^${name}`, "u") });
  const metric = label => body.getByRole("region", { name: "Состояние ZenMoney" }).locator(".ledger-metric")
    .evaluateAll((items, wanted) => items.find(item => item.querySelector("dt").textContent === wanted)?.querySelector("dd").textContent, label);
  const rowsOf = table => table.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.innerText.trim()))
    .filter(cells => cells.length > 1));

  async function shoot(name) {
    for (const [width, theme] of [[1440, "light"], [1440, "dark"], [1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(([selector, sizes]) => {
        const node = document.querySelector(selector);
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, [".ledger-zenmoney", allowedFontSizes]);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `zenmoney-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });

  // Not configured: the keys first; the return address is there to copy.
  await openZenmoney();
  assert.equal(await metric("Подключение"), "Не настроено");
  await body.getByRole("button", { name: "Подключить ZenMoney" }).waitFor();
  assert.equal(await body.getByRole("button", { name: "Подключить ZenMoney" }).isDisabled(), true);
  const callback = "http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback";
  assert.equal(await body.getByLabel("Адрес возврата (как в заявке)").inputValue(), callback);
  assert.equal(await body.getByLabel("Адрес Ledger (сюда приходит браузер)").inputValue(), callback);
  await body.getByRole("button", { name: "Копировать" }).click();
  await body.getByText("Адрес Ledger скопирован.").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), callback);
  // The address registered with ZenMoney is a relay on the tailnet; a local http one elsewhere is refused.
  const relay = "https://ledger-callback.example.ts.net:6361/zenmoney/callback";
  await body.getByLabel("Адрес возврата (как в заявке)").fill("http://ledger-callback.example.ts.net/zenmoney/callback");
  await body.getByRole("button", { name: "Сохранить адрес" }).click();
  await body.getByText(/^Адрес возврата: https/u).waitFor();
  await body.getByLabel("Адрес возврата (как в заявке)").fill(relay);
  await body.getByRole("button", { name: "Сохранить адрес" }).click();
  await body.getByText("Адрес возврата сохранён.").waitFor();
  await body.getByText("Указан вами.").waitFor();
  await shoot("start");
  await body.getByLabel("Consumer key").fill(fakeApp.key);
  await body.getByLabel("Consumer secret").fill(fakeApp.secret);
  await body.getByRole("button", { name: "Сохранить ключи" }).click();
  await body.getByText("Ключи сохранены в Credential Vault.").waitFor();
  assert.equal(await body.getByLabel("Consumer secret").inputValue(), "");

  // «Подключить»: BB opens ZenMoney's consent page; ZenMoney sends the browser back with a code and the state.
  await body.getByRole("button", { name: "Подключить ZenMoney" }).click();
  await body.getByText("Страница ZenMoney открыта в браузере. После разрешения вернитесь сюда.").waitFor();
  const opened = await page.evaluate(() => globalThis.__bbOpened);
  assert.equal(opened.length, 1);
  const back = zm.authorize(opened[0]);
  // ZenMoney sends the browser to the relay, which answers 302 to Ledger's route with the same query.
  assert.equal(`${back.origin}${back.pathname}`, relay);
  const answer = await harness.behavior.fetchHttp("GET", `/zenmoney/callback${back.search}`);
  assert.equal(answer.status, 200);
  assert.match(await answer.text(), /ZenMoney подключён/u);
  await openZenmoney();
  assert.equal(await metric("Подключение"), "Подключено");
  await body.getByRole("region", { name: "Состояние ZenMoney" }).getByText("Приложение ZenMoney", { exact: true }).waitFor();

  // The first sync: accounts and tags, nothing in Ledger until mapped.
  await tab("Подключение").click();
  await body.getByRole("button", { name: "Синхронизировать сейчас" }).click();
  await body.getByText("Готово: новых операций 0, связано с выпиской 0, обновлено 0, удалено 0, ожидают подтверждения 1.").waitFor();
  // A broken record is left out with its reason; the rest arrives.
  await body.getByText("операция 2026-02-30 · −1 · BBVA Visa · Сломанная запись: дата 2026-02-30").waitFor();
  assert.equal(await body.getByRole("region", { name: "Контекст расчётов" }).count(), 0);
  await tab("Счета").click();
  const accounts = body.getByRole("table", { name: "Счета ZenMoney" });
  await accounts.waitFor();
  const before = await rowsOf(accounts);
  assert.deepEqual(before.map(row => [row[0].split("\n")[0], row[1], row[3]]), [
    ["BBVA Visa", `1${" "}834,25${" "}€`, "0"], ["Кошелёк", `40,00${" "}€`, "0"], ["Revolut EUR", `80,00${" "}€`, "0"],
    ["Revolut USD", `21,50${" "}$`, "0"], ["Т-Банк Black", `−1${" "}200,50${" "}₽`, "0"],
  ]);
  assert.match(before[0][2], /Похоже: BBVA •• 1332/u);
  assert.match(before[1][2], /Наличные и долги не переносятся/u);
  await shoot("accounts");
  await accounts.getByRole("button", { name: "Сопоставить «BBVA Visa» с BBVA •• 1332" }).click();
  // The duplicate and (small slice 20) the question about «Revolut EUR», not bound yet, that operation 5 goes to; binding it
  // below takes the question away.
  await body.getByText(/^Готово: новых операций 3, связано с выпиской 1, обновлено 0, удалено 0, требует решения 2/u).waitFor();
  await accounts.getByRole("button", { name: "Сопоставить «Т-Банк Black» с Т-Банк •• 4321" }).click();
  await body.getByText(/^Готово: новых операций 1,/u).waitFor();
  await accounts.getByLabel("Счёт Ledger для «Revolut EUR»").selectOption({ label: "Revolut •• 8901" });
  await body.getByText(/^Готово: новых операций 1,/u).waitFor();
  // The mapping may change at any time, with or without what was taken over.
  await accounts.getByText("При смене счёта можно перенести и уже перенесённые операции (кроме сверенных и переводов).").first().waitFor();
  const operations = account => bb.storage.database().prepare("SELECT id, minor, description FROM ledger_bank_operations WHERE account=? ORDER BY date, id")
    .all(account).map(row => [row.id, row.minor, row.description]);
  assert.deepEqual(operations(ids.bbva), [
    ["s1", "-1250", "MERCADONA SINTESIS"], ["s2", "-420", "Café uno"], ["s3", "-420", "Café dos"],
    [`zm:${tx("3")}`, "-3000", "Zara · карта •• 1111"], [`zm:${tx("4")}`, "-900", "Farmacia"], [`zm:${tx("5")}:out`, "-10000", "Перевод ZenMoney"],
  ]);
  assert.deepEqual(operations(ids.tbank), [[`zm:${tx("7")}`, "-95025", "Shop · 10.00 USD"]]);

  // The duplicate needs the owner: two statement rows of the same sum and day.
  await tab("Требует решения").click();
  const decisions = body.getByRole("list", { name: "Требует решения" });
  await decisions.waitFor();
  assert.match(await decisions.innerText(), /Возможный дубль выписки · BBVA •• 1332/u);
  await shoot("decisions");
  await decisions.getByRole("button", { name: "Связать с операцией выписки Café dos" }).click();
  await body.getByText("Решать нечего: всё из ZenMoney перенесено без вопросов.").waitFor();

  // A change of a free operation updates it; a deleted one disappears; a change of a statement operation asks.
  zm.change("transaction", tx("3"), { outcome: 32.5 });
  zm.remove("transaction", tx("4"));
  zm.change("transaction", tx("1"), { outcome: 13 });
  zm.change("transaction", tx("6"), { hold: false });
  await tab("Подключение").click();
  await body.getByRole("button", { name: "Синхронизировать сейчас" }).click();
  // Small slice 16: the transfer of operation 5 (BBVA → Revolut EUR, both mapped now) is confirmed by this sync itself.
  await body.getByText("Готово: новых операций 1, связано с выпиской 0, обновлено 1, удалено 1, требует решения 1, подтверждено переводов 1.").waitFor();
  await body.getByRole("region", { name: "Состояние ZenMoney" }).getByText("подтверждено переводов: 1", { exact: true }).waitFor();
  await shoot("transfers-confirmed");
  assert.deepEqual(operations(ids.bbva).map(row => row.slice(0, 2)), [
    ["s1", "-1250"], ["s2", "-420"], ["s3", "-420"], [`zm:${tx("3")}`, "-3250"], [`zm:${tx("5")}:out`, "-10000"], [`zm:${tx("6")}`, "-330"],
  ]);
  await tab("Требует решения").click();
  assert.match(await decisions.innerText(), /Изменена в ZenMoney · BBVA •• 1332/u);
  await shoot("changed");
  await decisions.getByRole("button", { name: "Оставить как есть" }).click();
  await body.getByText("Решать нечего: всё из ZenMoney перенесено без вопросов.").waitFor();

  // Revolut EUR was mapped to the wrong account: move it to Openbank with what was taken over (a preview first).
  await tab("Счета").click();
  await accounts.getByLabel("Счёт Ledger для «Revolut EUR»").selectOption({ label: "Openbank •• 7892" });
  const moving = accounts.getByRole("group", { name: "Смена счёта для «Revolut EUR»" });
  // Small slice 16: operation 5's side here is a transfer the sync confirmed — a confirmed transfer stays where it is (as
  // one the owner confirmed did before): nothing taken over is left to move.
  await moving.getByText("Новый счёт: Openbank •• 7892. Перенести уже перенесённые операции: 0; 1 связаны со сверкой, переводом или выпиской и останутся.").waitFor();
  await shoot("move");
  await moving.getByRole("button", { name: "Перенести и сопоставить" }).click();
  await body.getByText(/^Готово: /u).waitFor();
  assert.deepEqual(operations(ids.spare), []);
  assert.deepEqual(operations(ids.revolut).map(row => row[0]), [`zm:${tx("5")}:in`]);

  // Tag hints: starting matches by name; the owner adds one.
  await tab("Теги").click();
  const tags = body.getByRole("table", { name: "Теги ZenMoney" });
  await tags.waitFor();
  assert.deepEqual((await rowsOf(tags)).map(row => [row[0], row[2]]), [["Кафе и рестораны", "По названию"], ["Хобби", "—"], ["продукты", "По названию"]]);
  await tags.getByLabel("Категория для тега «Хобби»").selectOption({ label: "Развлечения" });
  await tags.getByText("Выбрано вами").waitFor();
  await shoot("tags");

  // A refused refresh: «Нужно переподключить», sync stops, data stays; connecting again restores it.
  zm.expireAccess();
  zm.control.refuseRefresh = true;
  await tab("Подключение").click();
  await body.getByRole("button", { name: "Синхронизировать сейчас" }).click();
  await body.getByText("Нужно переподключить ZenMoney.", { exact: true }).waitFor();
  await openZenmoney();
  assert.equal(await metric("Подключение"), "Нужно переподключить");
  await body.getByText(/ZenMoney не продлил доступ/u).waitFor();
  await shoot("reconnect");
  assert.equal(operations(ids.bbva).length, 6);
  zm.control.refuseRefresh = false;
  await body.getByRole("button", { name: "Подключить ZenMoney" }).click();
  await body.getByText("Страница ZenMoney открыта в браузере. После разрешения вернитесь сюда.").waitFor();
  const again = await page.evaluate(() => globalThis.__bbOpened.at(-1));
  assert.equal((await harness.behavior.fetchHttp("GET", `/zenmoney/callback${zm.authorize(again).search}`)).status, 200);
  await openZenmoney();
  assert.equal(await metric("Подключение"), "Подключено");
  await body.getByRole("region", { name: "Состояние ZenMoney" }).getByText("Приложение ZenMoney", { exact: true }).waitFor();
  await tab("Подключение").click();
  await body.getByRole("button", { name: "Синхронизировать сейчас" }).click();
  await body.getByText(/^Готово: /u).waitFor();

  // Nothing secret reached the page, the plugin log or the vault's neighbours.
  const text = await page.evaluate(() => document.body.innerText);
  for (const secret of [fakeApp.key, fakeApp.secret, ...zm.issued]) {
    assert.equal(text.includes(secret), false);
    assert.equal(JSON.stringify(harness.logEntries).includes(secret), false);
  }
  assert.deepEqual([...vault.secrets.keys()].sort(), ["ledger-zenmoney:v1:app", "ledger-zenmoney:v1:token"]);
  for (const request of zm.requests.filter(row => row.path === "/v8/diff/")) {
    assert.deepEqual(Object.keys(JSON.parse(request.body)), ["currentClientTimestamp", "serverTimestamp"]);
  }
  assert.deepEqual(errors, []);
});

// Small slice 13: the second way in — a ready personal access token. The field is a password without autofill, empty after
// sending; the state names the way; a token refused later asks for a new token. 1280 and 390 px, light and dark.
test("ZenMoney: подключение готовым токеном, способ виден, поле пустеет; отказ токену — «вставьте новый токен»", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const zm = createFakeZenmoney();
  seedFakeZenmoney(zm);
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { harness, post, rpc, unlock } = await setup(t);
  const vault = fakeVault(harness);
  const token = await unlock();
  await seed((method, input = {}) => rpc(method, { token, ...input }));
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  await openSection(page, "ZenMoney");
  const state = body.getByRole("region", { name: "Состояние ZenMoney" });
  await state.waitFor();
  const field = body.getByLabel("Токен доступа", { exact: true });
  assert.deepEqual(await field.evaluate(node => [node.type, node.autocomplete]), ["password", "off"]);
  async function measure(name) {
    for (const [width, theme] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
      await page.waitForTimeout(150);
      const facts = await page.evaluate(([selector, sizes]) => {
        const node = document.querySelector(selector);
        const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
          .some(child => child.nodeType === 3 && child.textContent.trim()))
          .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
          .filter(([, , size]) => !sizes.includes(size));
        return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
      }, [".ledger-zenmoney", allowedFontSizes]);
      assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · ${name} ${width} ${theme}`);
      assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · ${name} ${width} ${theme}`);
      if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `zenmoney-token-${name}-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  }
  if (shots) await mkdir(shots, { recursive: true });
  await measure("start");
  // A token ZenMoney refuses: the refusal is said, nothing kept, the field is empty.
  await field.fill("synthetic-wrong-token");
  await body.getByRole("button", { name: "Подключить токеном", exact: true }).click();
  await body.getByText("ZenMoney не принял токен: проверьте его и вставьте снова.").waitFor();
  assert.equal(await field.inputValue(), "");
  assert.deepEqual([...vault.secrets.keys()], []);
  const personal = zm.personalToken();
  await field.fill(personal);
  await body.getByRole("button", { name: "Подключить токеном", exact: true }).click();
  // Connected, the screen opens «Счета» as after the consent page; «Подключение» names the way and the field is empty.
  await state.getByText("Подключено", { exact: true }).waitFor();
  await state.getByText("Готовый токен", { exact: true }).waitFor();
  await body.getByRole("tab", { name: /^Подключение/u }).click();
  await body.getByText("Сейчас подключено этим способом; новый токен заменит прежний.", { exact: false }).waitFor();
  assert.equal(await field.inputValue(), "");
  assert.equal((await page.content()).includes(personal), false);
  await measure("connected");
  // ZenMoney stops taking the token: the screen asks for a new one.
  zm.expireAccess();
  await body.getByRole("button", { name: "Синхронизировать сейчас", exact: true }).click();
  await body.getByText("ZenMoney не принял токен доступа: вставьте новый токен.").first().waitFor();
  await state.getByText("Нужен новый токен", { exact: true }).waitFor();
  await measure("refused");
  assert.deepEqual(errors, []);
});

// Small slice 13, item 3: «В выписке нет» — the statement covers the day, no pair: «Создать» or «Не брать». 1280 and 390 px.
test("ZenMoney: вопрос «В выписке нет» с действиями «Создать» и «Не брать»", { timeout: 180_000 }, async t => {
  // The stand's server lives at the browser's time: its days and deadlines do not move with the real date.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T05:00:00Z") });
  const zm = createFakeZenmoney();
  seedFakeZenmoney(zm);
  t.mock.method(globalThis, "fetch", zm.fetch(globalThis.fetch.bind(globalThis)));
  const { bb, harness, post, rpc, unlock } = await setup(t);
  fakeVault(harness);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const ids = await seed(call);
  await call("zenmoney.connectToken", { accessToken: zm.personalToken() });
  zm.transaction({ ...base, id: tx("1"), date: "2026-11-01", outcome: 7.77, payee: "Farmacia" });
  zm.transaction({ ...base, id: tx("2"), date: "2026-11-02", outcome: 9.99, payee: "Optica" });
  await call("zenmoney.sync");
  await call("zenmoney.map", { zmAccount: "zm-bbva", account: ids.bbva });
  await post("/owner/revoke", token);
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T05:00:00Z" }, workspacePath);
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  const body = page.locator("#body");
  const nav = page.locator("#left").getByRole("navigation", { name: "Разделы Ledger" });
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  await openSection(page, "ZenMoney");
  await body.getByRole("tab", { name: /^Требует решения/u }).click();
  const decisions = body.getByRole("list", { name: "Требует решения" });
  await decisions.waitFor();
  const items = decisions.locator(":scope > li");
  assert.equal(await items.count(), 2);
  assert.match(await items.first().innerText(), /^В выписке нет · BBVA •• 1332/u);
  for (const [width, theme] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(150);
    const facts = await page.evaluate(([selector, sizes]) => {
      const node = document.querySelector(selector);
      const odd = [...node.querySelectorAll("*")].filter(item => item.checkVisibility() && [...item.childNodes]
        .some(child => child.nodeType === 3 && child.textContent.trim()))
        .map(item => [item.tagName, item.textContent.trim().slice(0, 30), parseFloat(getComputedStyle(item).fontSize)])
        .filter(([, , size]) => !sizes.includes(size));
      return { overflow: document.documentElement.scrollWidth - innerWidth, odd };
    }, [".ledger-zenmoney", allowedFontSizes]);
    assert.equal(facts.overflow <= 0, true, `горизонтальная прокрутка · missing ${width} ${theme}`);
    assert.deepEqual(facts.odd, [], `размеры текста вне шкалы · missing ${width} ${theme}`);
    if (shots) await page.screenshot({ fullPage: true, path: resolve(shots, `zenmoney-missing-${width}-${theme}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await items.first().getByRole("button", { name: "Создать", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Требует решения"] > li').length === 1);
  await items.first().getByRole("button", { name: "Не брать", exact: true }).click();
  await body.getByText("Решать нечего: всё из ZenMoney перенесено без вопросов.").waitFor();
  const operations = bb.storage.database().prepare("SELECT id FROM ledger_bank_operations WHERE account=? ORDER BY date, id").all(ids.bbva)
    .map(row => row.id);
  assert.deepEqual(operations, [`zm:${tx("1")}`, "s1", "s2", "s3"]);
  assert.deepEqual(errors, []);
});
