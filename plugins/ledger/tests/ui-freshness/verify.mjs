// «Свежесть данных» (docs/specs/2026-12-12-ui-freshness-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): the line in the bar of «Обзор» names what is not fresh, unfolds into the sources
// with the way to mend each, and «Обновить всё» runs the sync and both rates together — one's refusal does not stop the
// others, and the money is read again. A lost connection leads to «ZenMoney», a stale statement to «Банковские счета».
// An account without any balance and a ZenMoney that is not connected are never «свежие»; a source whose state is not
// read says so in its row; the line itself fails only with the money and reads it again by «Повторить».
// The states of ZenMoney and of the rates are the stand's (`respond`): no network is touched. 1440 and 390 px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_FRESHNESS_SHOTS;
const now = "2026-12-12T10:00:00Z";
const sepa = (iban, bic) => ({ scheme: "sepa", iban, bic });

test("свежесть данных: строка, источники, «Обновить всё»", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  // The rates' sources are never asked on the stand: the Bank of Russia «answers» with no rates (a thrown error would be
  // tried again after a pause), anything else is not found. What the screen reads of the rates is the stand's anyway.
  t.mock.method(globalThis, "fetch", async target => {
    const url = new URL(String(target));
    const dotted = name => (url.searchParams.get(name) ?? "").replaceAll("/", ".");
    return url.hostname.endsWith("cbr.ru")
      ? new Response(`<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01239" DateRange1="${dotted("date_req1")}" DateRange2="${dotted("date_req2")}" name="Foreign Currency Market Dynamic"></ValCurs>`, { status: 200 })
      : new Response("", { status: 404 });
  });
  const { bb, post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const owner = { holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"] };
  const old = await call("accounts.create", { ...owner, bank: "Banco A", requisites: sepa("ES7921000813610123456789", "CAIXESBBXXX") });
  const recent = await call("accounts.create", { ...owner, bank: "Banco B", requisites: sepa("ES9121000418450200051332", "BBVAESMMXXX") });
  // An account that has no balance yet.
  const blank = await call("accounts.create", { ...owner, bank: "Banco C", requisites: sepa("ES4421000418450200099999", "BBVAESMMXXX") });
  const balance = bb.storage.database().prepare("INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(old.id, "EUR", "", "2026-12-01", "152679");
  balance.run(recent.id, "EUR", "", "2026-12-10", "10314");
  await post("/owner/revoke", token);

  // The stand's sources: ZenMoney as connected and synced half an hour ago; neither rate loaded today.
  const stand = { zen: { connected: true, needsReconnect: false, lastSyncAt: "2026-12-12T09:30:00Z" }, ecb: false, cbr: false, syncFails: true, ecbReadFails: false, cashFails: false };
  const respond = (method, value) => {
    if (method === "zenmoney.view") return { ...value, status: { ...value.status, configured: true, running: false, lastError: null, ...stand.zen } };
    if (method === "spainTax.refreshEcbRates") stand.ecb = true;
    if (method === "russiaTax.refreshCbrHistory") stand.cbr = true;
    if (method === "spainTax.ecbRates" || method === "spainTax.refreshEcbRates") return { ...value, loadedToday: stand.ecb, currencies: [], last: null };
    if (method === "russiaTax.cbrHistory" || method === "russiaTax.refreshCbrHistory") return { ...value, loadedToday: stand.cbr, run: null };
    return value;
  };
  const fail = method => method === "zenmoney.sync" && stand.syncFails ? { code: "conflict", message: "ZenMoney не ответил." }
    : method === "spainTax.ecbRates" && stand.ecbReadFails || method === "cashflow.view" && stand.cashFails ? { code: "not_found", message: "not found" } : undefined;
  const { page, errors, calls } = await openLedger(t, { post, rpc, time: now, respond, fail, context: { timezoneId: "UTC" } }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Обзор");
  const reads = method => calls.log.filter(row => row.method === method).length;
  const line = page.getByRole("region", { name: "Свежесть данных" });
  const items = () => line.locator("dl > div").evaluateAll(rows => rows.map(row => [row.dataset.state, ...[...row.children].map(cell => cell.textContent)]));
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };

  // 1. The line names what is not fresh; the sources are folded.
  await line.getByText("Стоит обновить: остатки 2 счетов, курсы ЕЦБ, курсы ЦБ РФ", { exact: true }).waitFor();
  assert.equal(await line.getAttribute("data-state"), "stale");
  assert.equal(await line.locator("dl").isVisible(), false);
  // It stands at the end of the summary's bar, on the region switch's line, and nothing runs sideways.
  assert.deepEqual(await page.evaluate(() => {
    const bar = document.querySelector(".ledger-summary-bar").getBoundingClientRect();
    const region = document.querySelector(".ledger-summary-bar .ledger-segmented").getBoundingClientRect();
    const fresh = document.querySelector(".ledger-freshness").getBoundingClientRect();
    return { after: fresh.left >= region.right, sameLine: fresh.top < region.bottom, atEnd: Math.round(bar.right - fresh.right), sideways: document.documentElement.scrollWidth - innerWidth };
  }), { after: true, sameLine: true, atEnd: 0, sideways: 0 });
  await shot("freshness-1440");

  // 2. Unfolded: every source with its state and the way to mend it. The list opens under the line: the region switch
  // and the line stay where they were, on one axis.
  const places = () => page.evaluate(() => {
    const middle = selector => { const box = document.querySelector(selector).getBoundingClientRect(); return Math.round(box.top + box.height / 2); };
    return { region: middle(".ledger-summary-bar .ledger-segmented"), line: middle(".ledger-freshness summary"), button: middle(".ledger-freshness > .ledger-button") };
  });
  const folded = await places();
  assert.deepEqual([Math.abs(folded.region - folded.line) <= 1, Math.abs(folded.region - folded.button) <= 1], [true, true], JSON.stringify(folded));
  await line.locator("summary").click();
  assert.deepEqual(await places(), folded);
  assert.deepEqual(await items(), [
    ["fresh", "ZenMoney", "Синхронизация сегодня в 09:30"],
    ["stale", "Остатки счетов", "Старше 7 дней: Banco A •• 6789 (от 01.12.2026). Нет остатка: Banco C •• 9999 Загрузить выписку"],
    ["stale", "Курсы ЕЦБ", "Сегодня не загружались"],
    ["stale", "Курсы ЦБ РФ", "Сегодня не загружались"],
  ]);
  await shot("freshness-open");

  // 3. «Обновить всё»: the three are asked once each; ZenMoney's refusal does not stop the rates. The money is read
  // again, the line says what is left.
  const before = { cash: reads("cashflow.view"), sync: reads("zenmoney.sync"), ecb: reads("spainTax.refreshEcbRates"), cbr: reads("russiaTax.refreshCbrHistory") };
  assert.deepEqual([before.sync, before.ecb, before.cbr], [0, 0, 0]);
  await line.getByRole("button", { name: "Обновить всё", exact: true }).click();
  await line.getByRole("status").getByText("Обновлено: курсы ЕЦБ, курсы ЦБ РФ.", { exact: true }).waitFor();
  await line.getByRole("alert").getByText("Не обновлено: ZenMoney — ZenMoney не ответил.", { exact: true }).waitFor();
  await line.getByText("Стоит обновить: остатки 2 счетов", { exact: true }).waitFor();
  assert.deepEqual([reads("zenmoney.sync"), reads("spainTax.refreshEcbRates"), reads("russiaTax.refreshCbrHistory")], [1, 1, 1]);
  for (let step = 0; step < 60 && reads("cashflow.view") === before.cash; step++) await page.waitForTimeout(50);
  await page.waitForTimeout(600);
  assert.equal(reads("cashflow.view"), before.cash + 1);
  assert.deepEqual((await items()).map(row => [row[0], row[1]]), [["fresh", "ZenMoney"], ["stale", "Остатки счетов"], ["fresh", "Курсы ЕЦБ"], ["fresh", "Курсы ЦБ РФ"]]);

  // 4. A stale statement is mended on «Банковские счета».
  await line.getByRole("button", { name: "Загрузить выписку", exact: true }).click();
  await sectionShown(page, "Банковские счета");

  // 5. A lost connection is a problem and leads to «ZenMoney»; «Обновить всё» does not ask the sync then.
  stand.zen = { connected: false, needsReconnect: true, lastSyncAt: "2026-12-12T09:30:00Z" };
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByText("Требует внимания: ZenMoney, остатки 2 счетов", { exact: true }).waitFor();
  assert.equal(await line.getAttribute("data-state"), "problem");
  await line.locator("summary").click();
  assert.deepEqual((await items())[0], ["problem", "ZenMoney", "Подключение потеряно: нужно подключить заново Открыть ZenMoney"]);
  await line.getByRole("button", { name: "Обновить всё", exact: true }).click();
  await line.getByRole("status").getByText("Обновлено: курсы ЕЦБ, курсы ЦБ РФ.", { exact: true }).waitFor();
  assert.equal(await line.getByRole("alert").count(), 0);
  assert.equal(reads("zenmoney.sync"), 1);
  await line.getByRole("button", { name: "Открыть ZenMoney", exact: true }).click();
  await sectionShown(page, "ZenMoney");

  // ZenMoney set up but not connected is a problem too: nothing keeps its accounts, and a run cannot reach it.
  stand.zen = { connected: false, needsReconnect: false, lastSyncAt: "2026-12-12T09:30:00Z" };
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByText("Требует внимания: ZenMoney, остатки 2 счетов", { exact: true }).waitFor();
  await line.locator("summary").click();
  assert.deepEqual((await items())[0], ["problem", "ZenMoney", "Не подключён: счета, которые он вёл, не обновляются Открыть ZenMoney"]);
  await line.getByRole("button", { name: "Обновить всё", exact: true }).click();
  await line.getByRole("status").getByText("Обновлено: курсы ЕЦБ, курсы ЦБ РФ.", { exact: true }).waitFor();
  assert.equal(reads("zenmoney.sync"), 1);

  // 6. Everything fresh: the line says so with the sync's time. The statement of «Banco A» came meanwhile, and the
  // first one of «Banco C». Until the latter came the line was not fresh.
  balance.run(old.id, "EUR", "", "2026-12-11", "152679");
  stand.zen = { connected: true, needsReconnect: false, lastSyncAt: "2026-12-12T09:30:00Z" };
  await openSection(page, "Банковские счета");
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByText("Стоит обновить: остатки 1 счёта", { exact: true }).waitFor();
  await line.locator("summary").click();
  assert.deepEqual((await items())[1], ["stale", "Остатки счетов", "Нет остатка: Banco C •• 9999 Загрузить выписку"]);
  balance.run(blank.id, "EUR", "", "2026-12-12", "500");
  await openSection(page, "Банковские счета");
  stand.zen = { connected: true, needsReconnect: false, lastSyncAt: "2026-12-12T09:30:00Z" };
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByText("Данные свежие · синхронизация сегодня в 09:30", { exact: true }).waitFor();
  assert.equal(await line.getAttribute("data-state"), "fresh");

  // 7. A narrow pane: the line goes under the region switch, nothing runs sideways, the sources unfold in place.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  await line.locator("summary").click();
  assert.deepEqual(await page.evaluate(() => {
    const region = document.querySelector(".ledger-summary-bar .ledger-segmented").getBoundingClientRect();
    const fresh = document.querySelector(".ledger-freshness").getBoundingClientRect();
    const list = document.querySelector(".ledger-freshness dl").getBoundingClientRect();
    return { under: fresh.top >= region.bottom, inside: list.right <= innerWidth && list.left >= 0, sideways: document.documentElement.scrollWidth - innerWidth };
  }), { under: true, inside: true, sideways: 0 });
  await shot("freshness-390");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 8. A source whose state is not read says so in its row; the others are told as they are and the run is offered.
  stand.ecbReadFails = true;
  await openSection(page, "Банковские счета");
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByText("Требует внимания: курсы ЕЦБ", { exact: true }).waitFor();
  await line.locator("summary").click();
  assert.deepEqual(await items(), [
    ["fresh", "ZenMoney", "Синхронизация сегодня в 09:30"],
    ["fresh", "Остатки счетов", "Не старше 7 дней"],
    ["problem", "Курсы ЕЦБ", "Состояние не прочитано: Запрошенные данные Ledger не найдены."],
    ["fresh", "Курсы ЦБ РФ", "Загружены сегодня"],
  ]);
  assert.equal(await line.getByRole("button", { name: "Обновить всё", exact: true }).isEnabled(), true);
  stand.ecbReadFails = false;

  // 9. Without the money there are no balances to tell of: the line says the read failed, «Повторить» reads it again.
  stand.cashFails = true;
  await openSection(page, "Банковские счета");
  await openSection(page, "Обзор");
  await sectionShown(page, "Обзор");
  await line.getByRole("alert").getByText("Свежесть данных не прочитана: Запрошенные данные Ledger не найдены.", { exact: true }).waitFor();
  stand.cashFails = false;
  await line.getByRole("button", { name: "Повторить", exact: true }).click();
  await line.getByText("Данные свежие · синхронизация сегодня в 09:30", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
