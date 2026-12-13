// «Из чего складывается сумма» (docs/specs/2026-12-13-ui-breakdown-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): a figure of «Обзор» opens its rows in place — by the pointer and by the keyboard —
// and every row is a sum the server answered, with the figure's own total under them. 1440 and 390 px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_BREAKDOWN_SHOTS;
const nb = " ";
const now = "2026-12-12T10:00:00Z";
const sepa = (iban, bic) => ({ scheme: "sepa", iban, bic });

test("из чего складывается сумма", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { bb, post, rpc, unlock } = await setup(t);
  const call = async (method, input = {}) => rpc(method, { token: await unlock(), ...input });
  const owner = { holder: "Синтетический Владелец", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"] };
  const a = await call("accounts.create", { ...owner, bank: "Banco A", requisites: sepa("ES7921000813610123456789", "CAIXESBBXXX") });
  const b = await call("accounts.create", { ...owner, bank: "Banco B", requisites: sepa("ES9121000418450200051332", "BBVAESMMXXX") });
  const balance = bb.storage.database().prepare("INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(a.id, "EUR", "", "2026-12-11", "150000");
  balance.run(b.id, "EUR", "", "2026-12-10", "25050");

  const { page, errors } = await openLedger(t, { post, rpc, trusted: true, time: now }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sectionShown(page, "Обзор");
  const summary = page.getByRole("region", { name: "Сводка денег" });
  await summary.getByRole("radio", { name: "Испания", exact: true }).click();
  const figure = name => summary.getByRole("article", { name, exact: true });
  const rows = name => figure(name).locator(".ledger-summary-breakdown > div").evaluateAll(items => items.map(item => [item.dataset.depth ?? "total", item.querySelector("dt").textContent, item.querySelector("dd").textContent]));
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };

  // 1. «На счетах» opens by the pointer: each account with its balance, the figure's own total under them.
  const accounts = figure("На счетах");
  await accounts.locator(".ledger-summary-value").getByText(`1${nb}750,50${nb}€`, { exact: true }).waitFor();
  assert.equal(await accounts.locator(".ledger-summary-breakdown").isVisible(), false);
  await accounts.locator("summary").click();
  // The accounts come in the server's order (the stand's ids are random): compared as a set, the total last.
  const accountRows = await rows("На счетах");
  assert.deepEqual([accountRows.slice(0, -1).sort((x, y) => x[1].localeCompare(y[1])), accountRows.at(-1)], [[
    ["0", "Banco A •• 6789", `1${nb}500,00${nb}€`],
    ["0", "Banco B •• 1332", `250,50${nb}€`],
  ], ["total", "= На счетах", `1${nb}750,50${nb}€`]]);
  assert.equal(await accounts.locator("summary").getAttribute("aria-label"), `На счетах: 1${nb}750,50${nb}€. Из чего складывается`);

  // 2. «Свободно сейчас» opens by the keyboard: the accounts less each reserve; a reserve without data is named.
  const free = figure("Свободно сейчас");
  await free.locator("summary").focus();
  await page.keyboard.press("Enter");
  const freeRows = await rows("Свободно сейчас");
  assert.deepEqual(freeRows[0], ["0", "На счетах", `1${nb}750,50${nb}€`]);
  assert.deepEqual(freeRows.slice(1, -1).map(row => row[1].slice(0, 1)), freeRows.slice(1, -1).map(() => "−"));
  assert.equal(freeRows.at(-1)[1], "= Свободно");
  // The total is the figure itself.
  assert.equal(freeRows.at(-1)[2], await free.locator(".ledger-summary-value").textContent());
  // The rows take the card's width, not the figure's.
  assert.equal(await page.evaluate(() => {
    const card = document.querySelector('[data-figure="free"]').getBoundingClientRect(), list = document.querySelector('[data-figure="free"] .ledger-summary-breakdown').getBoundingClientRect();
    return list.width >= card.width - 60;
  }), true);
  await shot("breakdown-1440");
  // Enter again folds it.
  await page.keyboard.press("Enter");
  assert.equal(await free.locator(".ledger-summary-breakdown").isVisible(), false);

  // 3. A figure with nothing behind it opens nothing: «Ожидается по счетам» without invoices.
  assert.equal(await figure("Ожидается по счетам").locator("summary").count(), 0);

  // 4. A narrow pane: the rows stay inside the card, nothing runs sideways.
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => {
    const card = document.querySelector('[data-figure="accounts"]').getBoundingClientRect();
    const list = document.querySelector('[data-figure="accounts"] .ledger-summary-breakdown').getBoundingClientRect();
    return { inside: list.left >= card.left && list.right <= card.right, wide: list.width >= card.width - 60, sideways: document.documentElement.scrollWidth - innerWidth };
  }), { inside: true, wide: true, sideways: 0 });
  await shot("breakdown-390");
  assert.deepEqual(errors, []);
});
