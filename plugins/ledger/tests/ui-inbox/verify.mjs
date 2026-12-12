// Inbox, «Очередь», against the real server on the native-workspace stand (variables: tests/native-workspace/README.md):
// the groups with their counts, the figures, a row that opens its screen, the keyboard on the groups, the narrow page.
// Synthetic: a transfer between two own accounts the owner has not confirmed — the one thing that waits.
// LEDGER_INBOX_SHOTS saves the screenshots.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_INBOX_SHOTS;

test("Inbox: группы со счётчиками, цифры, строка открывает свой экран, клавиатура, узкая страница", { timeout: 180_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES7921000813610123456789") });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES9121000418450200051332") });
  const csv = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await csv(business, ["t1,2026-12-01,-1000.00,EUR,Traspaso a cuenta propia"]);
  await csv(personal, ["t2,2026-12-01,1000.00,EUR,Traspaso desde cuenta propia"]);
  assert.equal((await call("accounts.transfers")).suggested.length, 1, "посев: один предложенный перевод");
  await post("/owner/revoke", token);

  // A saved link opens the queue; the area's sub-navigation marks it.
  const { page, errors } = await openLedger(t, { post, rpc, time: "2026-12-03T10:00:00Z" }, workspacePath + "/inbox");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Очередь");
  const body = page.locator("#body");
  const inbox = body.getByRole("region", { name: "Очередь решений" });
  const groups = inbox.getByRole("radiogroup", { name: "Группа очереди" });
  const queue = inbox.getByRole("region", { name: "Очередь", exact: true });
  await queue.getByRole("button").first().waitFor();
  await inbox.getByText("Загрузка очереди…").waitFor({ state: "detached" });

  // One thing waits: the transfer. The stand has no Meetings plugin, so the meetings' queue may be incomplete: its
  // counts read from below, and so does the total.
  assert.deepEqual(await groups.getByRole("radio").allTextContents(), ["Все · не меньше 1", "Встречи · не меньше 0", "Банк · 1", "Документы · 0", "Налоги · 0"]);
  assert.deepEqual(await inbox.locator("article").evaluateAll(nodes => nodes.map(node => [node.getAttribute("aria-label"), node.querySelector("strong").textContent, node.querySelector("p:last-child").textContent])),
    [["Ждёт решения", "не меньше 1", "Не всё прочитано"], ["Встречи к разбору", "0", "очередь может быть неполной"], ["Учтено встреч за месяц", "0", "очередь может быть неполной"]]);
  await inbox.getByRole("region", { name: "Встречи к разбору" }).getByRole("alert").getByText(/^Очередь встреч может быть неполной: Плагин встреч недоступен/u).waitFor();
  assert.deepEqual(await queue.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))), ["Переводы между своими счетами: 1"]);
  if (shots) await page.screenshot({ path: resolve(shots, "inbox-1440.png"), fullPage: true });
  // The wide dashboard (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W5). At 2560 px the page is the pane less
  // its gutters (2283 px); the queue and the meetings to sort stand side by side under the figures, 14 px apart and
  // equal: (2283 − 14) / 2 px. At 1440 px the meetings stand under the queue, as before.
  const cards = () => inbox.evaluate(root => {
    const [queue, meetings] = [...root.querySelectorAll(":scope > .ledger-inbox-card")].map(node => node.getBoundingClientRect());
    const figures = root.querySelector(".ledger-inbox-figures").getBoundingClientRect();
    return { page: Math.round(root.getBoundingClientRect().width), figures: Math.round(figures.width), queue: Math.round(queue.width), meetings: Math.round(meetings.width),
      gap: Math.round(meetings.left - queue.right), beside: meetings.top === queue.top, underFigures: queue.top >= figures.bottom,
      scroll: document.documentElement.scrollWidth <= innerWidth };
  });
  await page.setViewportSize({ width: 2560, height: 1200 });
  await page.waitForTimeout(150);
  assert.deepEqual(await cards(), { page: 2283, figures: 2283, queue: 1135, meetings: 1135, gap: 14, beside: true, underFigures: true, scroll: true });
  if (shots) await page.screenshot({ path: resolve(shots, "inbox-2560.png") });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(150);
  assert.deepEqual(await cards(), { page: 1163, figures: 1163, queue: 1163, meetings: 1163, gap: -1163, beside: false, underFigures: true, scroll: true });

  // The keyboard: arrows move the choice of the group and the list follows it.
  await groups.getByRole("radio", { name: "Все · не меньше 1" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await groups.getByRole("radio", { name: "Встречи · не меньше 0" }).getAttribute("aria-checked"), "true");
  // An incomplete queue with nothing found is not «ничего не ждёт»: the list stays silent, the warning speaks.
  assert.equal(await queue.getByRole("button").count(), 0);
  assert.equal(await queue.getByText("В этой группе ничего не ждёт.", { exact: true }).count(), 0);
  await page.keyboard.press("ArrowRight");
  assert.equal(await groups.getByRole("radio", { name: "Банк · 1" }).getAttribute("aria-checked"), "true");
  assert.deepEqual(await queue.getByRole("button").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))), ["Переводы между своими счетами: 1"]);
  assert.equal(await inbox.getByRole("region", { name: "Встречи к разбору" }).count(), 0, "встречи — только под «Все» и «Встречи»");
  await page.keyboard.press("ArrowRight");
  await queue.getByText("В этой группе ничего не ждёт.", { exact: true }).waitFor();
  await page.keyboard.press("ArrowLeft");

  // Widths: the page never scrolls sideways.
  for (const width of [1163, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `горизонтальная прокрутка · ${width}`);
    if (shots) await page.screenshot({ path: resolve(shots, `inbox-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });

  // The row opens «Разбор», where the proposed transfers are decided one by one.
  await queue.getByRole("button", { name: "Переводы между своими счетами: 1" }).click();
  await sectionShown(page, "Разбор");
  assert.deepEqual(errors, []);
});
