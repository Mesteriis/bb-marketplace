// «Разбор» (docs/specs/2026-12-12-ui-triage-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): the queue's row opens it; a pair is read with both accounts, days, sums and the
// bank's words; the keys skip, refuse, confirm and take the last decision back — heard only while the focus is on the
// screen, which takes it on opening and keeps it through a decision; plain pairs are confirmed together from a dialog in
// which the keys mean nothing, and are taken back together even when one decision is gone already; the pass ends on an
// empty queue. 1440 and 390 px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_TRIAGE_SHOTS;
const nb = "\u00a0";
const now = "2026-12-05T10:00:00Z";
const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });

test("разбор переводов: клавиши, отмена, пачка и пустая очередь", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method, input = {}) => rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Synthetic Autónomo" });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", businessId: "biz",
    kind: "current", currencies: ["EUR"], requisites: sepa("ES7921000813610123456789") });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: sepa("ES9121000418450200051332") });
  const csv = async (id, lines) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  await csv(business, ["a1,2026-12-01,-1000.00,EUR,Traspaso a cuenta propia", "b1,2026-12-02,-250.00,EUR,Traspaso mensual", "c1,2026-12-03,-75.00,EUR,Bizum enviado"]);
  await csv(personal, ["a2,2026-12-01,1000.00,EUR,Traspaso desde cuenta propia", "b2,2026-12-02,250.00,EUR,Abono traspaso", "c2,2026-12-04,75.00,EUR,Bizum recibido"]);
  const queued = async () => (await rpc("accounts.transferQueue", { token: await unlock() })).pairs.map(pair => pair.from.id);
  const decided = async () => (await rpc("accounts.transfers", { token: await unlock() })).decided.map(row => `${row.from.id}:${row.state}`).sort();
  assert.deepEqual(await queued(), ["a1", "b1", "c1"], "посев: три предложенные пары");
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, time: now }, workspacePath + "/inbox");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByLabel("Ключ доступа").fill("A".repeat(43));
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await sectionShown(page, "Очередь");
  await page.getByRole("region", { name: "Очередь", exact: true }).getByRole("button", { name: "Переводы между своими счетами: 3" }).click();
  await sectionShown(page, "Разбор");
  const main = page.getByRole("region", { name: "Разбор переводов" });
  const card = main.getByRole("article", { name: "Пара к решению" });
  const progress = main.locator(".ledger-triage-progress");
  const sides = () => card.locator(".ledger-triage-side").evaluateAll(rows => rows.map(row => [...row.children].map(cell => cell.textContent)));
  const said = main.getByRole("status");
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };
  const shows = async (text, sum) => { await progress.getByText(text, { exact: true }).waitFor(); await card.getByText(`−${sum}${nb}€`).waitFor(); };

  // 1. The first pair: both sides with the account, the signed sum, the day and the bank's words.
  await shows("1 из 3", "1 000,00");
  const first = await sides();
  assert.deepEqual(first.map(row => [row[0], row[2], row[3], row[4]]), [
    ["Списание", `−1${nb}000,00${nb}€`, "01.12.2026", "Traspaso a cuenta propia"],
    ["Поступление", `+1${nb}000,00${nb}€`, "01.12.2026", "Traspaso desde cuenta propia"],
  ]);
  assert.match(first[0][1], /BBVA/u);
  assert.match(first[1][1], /Revolut/u);
  // The pass stands beside the pair from a pane of 1100 px.
  assert.deepEqual(await page.evaluate(() => {
    const main = document.querySelector(".ledger-triage-main").getBoundingClientRect();
    const side = document.querySelector(".ledger-triage-side-column").getBoundingClientRect();
    return { beside: side.left >= main.right, width: Math.round(side.width), sideways: document.documentElement.scrollWidth - innerWidth };
  }), { beside: true, width: 460, sideways: 0 });

  await shot("triage-1440");

  // The keys are the screen's own. Opening it puts the focus on it; with the focus anywhere else (here: nowhere, as on
  // a control of BB around the page) a key decides nothing. A press on the screen gives the keys back.
  const focusOn = () => page.evaluate(() => {
    const active = document.activeElement;
    return active?.classList.contains("ledger-triage") ? "screen" : active?.closest(".ledger-triage") ? "inside" : active === document.body ? "body" : "outside";
  });
  assert.equal(await focusOn(), "screen");
  await page.evaluate(() => document.activeElement.blur());
  assert.equal(await focusOn(), "body");
  for (const key of ["Backspace", "Enter", "ArrowRight", "?"]) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  assert.deepEqual([await queued(), await decided(), await progress.textContent(), await page.getByRole("region", { name: "Клавиши" }).locator("dl").count()],
    [["a1", "b1", "c1"], [], "1 из 3", 0]);
  await main.getByRole("heading", { name: "Переводы между своими счетами" }).click();
  assert.equal(await focusOn(), "screen");
  // A button is named by its words; the key is told apart from the name.
  assert.deepEqual(await card.getByRole("button").evaluateAll(buttons => buttons.map(button => [button.textContent, button.getAttribute("aria-keyshortcuts"), button.querySelector("kbd")?.getAttribute("aria-hidden")])),
    [["Это перевод Enter", "Enter", "true"], ["Не перевод ⌫", "Backspace", "true"], ["Пропустить →", "ArrowRight", "true"]]);
  await card.getByRole("button", { name: "Это перевод", exact: true }).waitFor();

  // 2. «?» shows the keys and hides them.
  const keys = page.getByRole("region", { name: "Клавиши" });
  assert.equal(await keys.locator("dl").count(), 0);
  await page.keyboard.press("?");
  assert.deepEqual(await keys.locator("dl > div").evaluateAll(rows => rows.map(row => row.textContent)),
    ["EnterЭто перевод", "⌫Не перевод", "→Пропустить", "ZОтменить последнее решение", "?Показать или скрыть клавиши"]);
  await page.keyboard.press("?");
  assert.equal(await keys.locator("dl").count(), 0);

  // 3. → passes the pair by: it stays in the queue.
  await page.keyboard.press("ArrowRight");
  await shows("2 из 3", "250,00");
  assert.equal(await said.textContent(), "Пара пропущена: она останется в очереди.");
  assert.deepEqual(await queued(), ["a1", "b1", "c1"]);

  // 4. ⌫ refuses the pair; Z takes the refusal back and the pair is on screen again.
  await page.keyboard.press("Backspace");
  await shows("3 из 3", "75,00");
  assert.equal(await said.textContent(), "Пара отклонена: это не перевод.");
  assert.deepEqual([await queued(), await decided()], [["a1", "c1"], ["b1:rejected"]]);
  const last = page.getByRole("region", { name: "Последнее решение" });
  await last.getByText(`Отклонена пара на 250,00${nb}€.`).waitFor();
  await page.keyboard.press("z");
  await shows("2 из 3", "250,00");
  assert.equal(await said.textContent(), "Решение отменено: пара снова в очереди.");
  assert.deepEqual([await queued(), await decided()], [["a1", "b1", "c1"], []]);
  await last.getByText("В этом проходе решений ещё не было.").waitFor();

  // 5. Plain pairs — the same day — are confirmed together from a dialog that lists them; a key pressed while the
  // dialog is open decides nothing.
  const plain = page.getByRole("region", { name: "Очевидные пары" });
  await plain.getByText("Сумма и день списания и поступления совпадают: 2 пары.").waitFor();
  await plain.getByRole("button", { name: "Показать и подтвердить вместе" }).click();
  const dialog = page.getByRole("dialog", { name: "Подтвердить очевидные пары" });
  assert.deepEqual(await dialog.getByRole("region", { name: "Пары к подтверждению" }).locator("li .ledger-triage-list-sum").allTextContents(),
    [`1${nb}000,00${nb}€`, `250,00${nb}€`]);
  await shot("triage-together");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(300);
  assert.deepEqual([await queued(), await decided(), await dialog.isVisible()], [["a1", "b1", "c1"], [], true]);
  await dialog.getByRole("button", { name: "Подтвердить 2 перевода" }).click();
  await dialog.waitFor({ state: "detached" });
  await shows("3 из 3", "75,00");
  assert.equal(await said.textContent(), "Подтверждено вместе: 2 перевода.");
  assert.deepEqual([await queued(), await decided()], [["c1"], ["a1:confirmed", "b1:confirmed"]]);
  // The pair left is not plain (the next day): the block is gone.
  assert.equal(await plain.count(), 0);

  // 6. Z takes the whole confirmation back: the pairs are plain proposals again, nothing is left of the decisions. One
  // of them was taken back elsewhere meanwhile — the step does not stop on it. The focus stayed on the screen through
  // the dialog, so the key is heard.
  await last.getByText("Подтверждено вместе: 2 перевода.").waitFor();
  assert.equal(await focusOn(), "screen");
  await rpc("accounts.withdrawDecision", { token: await unlock(), from: { account: business, id: "a1" }, to: { account: personal, id: "a2" } });
  await page.keyboard.press("z");
  await said.getByText("Отменено: 2 пары снова в очереди.").waitFor();
  assert.deepEqual([await queued(), await decided()], [["a1", "b1", "c1"], []]);
  assert.equal(await main.getByRole("alert").count(), 0);
  await last.getByText("В этом проходе решений ещё не было.").waitFor();

  // 7. Enter confirms; the buttons do the same as the keys. The pass ends on an empty queue with the way back.
  await shows("2 из 3", "250,00");
  await page.keyboard.press("Enter");
  await said.getByText("Перевод подтверждён.").waitFor();
  await shows("3 из 3", "75,00");
  // A decision by the button takes the button away with the pair: the focus comes back to the screen.
  await card.getByRole("button", { name: "Это перевод", exact: true }).click();
  await main.getByRole("button", { name: "Пройти пропущенные" }).waitFor();
  assert.equal(await focusOn(), "screen");
  await main.getByText("Остались только пропущенные: 1 пара.").waitFor();
  await main.getByRole("button", { name: "Пройти пропущенные" }).click();
  await card.getByText(`−1 000,00${nb}€`).waitFor();

  // 8. A narrow pane: the pass goes under the pair and nothing runs sideways (the finger's sizes: tests/ui-density).
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => {
    const main = document.querySelector(".ledger-triage-main").getBoundingClientRect();
    const side = document.querySelector(".ledger-triage-side-column").getBoundingClientRect();
    return { under: side.top >= main.bottom, sideways: document.documentElement.scrollWidth - innerWidth };
  }), { under: true, sideways: 0 });
  await shot("triage-390");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await card.getByRole("button", { name: "Не перевод", exact: true }).click();
  await main.getByText("Все пары разобраны.").waitFor();
  assert.deepEqual([await queued(), await decided()], [[], ["a1:rejected", "b1:confirmed", "c1:confirmed"]]);
  await main.getByRole("button", { name: "К очереди" }).click();
  await sectionShown(page, "Очередь");
  assert.deepEqual(errors, []);
});
