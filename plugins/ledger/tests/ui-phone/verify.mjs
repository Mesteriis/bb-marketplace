// The phone (docs/specs/2026-12-13-ui-phone-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): the screens of the eight improvements at 390×844 with a finger — «Обзор» with its
// freshness line and an open figure, «Разбор», an account's card with the bar of «Отменить», «Сроки», «Перейти».
// Every control is at least 40 px high, keys are not offered where there is no keyboard, nothing runs sideways.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_PHONE_SHOTS;
const now = "2026-12-05T10:00:00Z";
const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });

test("телефон: новые экраны пальцем", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { bb, post, rpc, unlock } = await setup(t);
  const call = async (method, input = {}) => rpc(method, { token: await unlock(), ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Synthetic Autónomo" });
  const { id: business } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", businessId: "biz", kind: "current", currencies: ["EUR"], requisites: sepa("ES7921000813610123456789") });
  const { id: personal } = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"], requisites: sepa("ES9121000418450200051332") });
  const csv = async (id, lines) => { const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n"; const preview = await call("accounts.previewImport", { id, format: "csv", content }); await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token }); };
  await csv(business, ["a1,2026-12-01,-1000.00,EUR,Traspaso a cuenta propia", "b1,2026-12-02,-250.00,EUR,Traspaso mensual"]);
  await csv(personal, ["a2,2026-12-01,1000.00,EUR,Traspaso desde cuenta propia", "b2,2026-12-02,250.00,EUR,Abono traspaso"]);
  const balance = bb.storage.database().prepare("INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(business, "EUR", "", "2026-12-04", "150000");
  balance.run(personal, "EUR", "", "2026-11-20", "25050");

  const { page, errors } = await openLedger(t, { post, rpc, trusted: true, time: now, context: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } }, workspacePath);
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };
  /** Ledger's own visible controls lower than a finger's 40 px, and how far the page runs sideways. */
  const measure = () => page.evaluate(() => ({
    small: [...document.querySelectorAll(".ledger-theme :is(button, summary, input, select, [role=radio], [role=option])")]
      .filter(node => node.checkVisibility() && node.getBoundingClientRect().height >= 2 && node.getBoundingClientRect().height < 40)
      .map(node => `${(node.textContent.trim() || node.getAttribute("aria-label") || node.tagName).slice(0, 30)}: ${Math.round(node.getBoundingClientRect().height)}`),
    sideways: document.documentElement.scrollWidth - innerWidth,
  }));

  // 1. «Обзор»: the freshness line and a figure, open.
  await sectionShown(page, "Обзор");
  await page.locator(".ledger-freshness summary").waitFor();
  await page.locator(".ledger-freshness summary").click();
  await page.getByRole("radio", { name: "Испания" }).click();
  await page.locator('[data-figure="free"] summary').click();
  await page.locator('[data-figure="free"] .ledger-summary-breakdown').waitFor();
  assert.deepEqual(await measure(), { small: [], sideways: 0 });
  await shot("phone-overview");

  // 2. «Разбор»: the buttons say what they do; no keys are shown without a keyboard.
  await openSection(page, "Разбор");
  await sectionShown(page, "Разбор");
  await page.getByRole("article", { name: "Пара к решению" }).waitFor();
  assert.deepEqual([await page.locator(".ledger-triage kbd").evaluateAll(keys => keys.filter(key => key.checkVisibility()).length),
    await page.getByRole("region", { name: "Клавиши" }).isVisible()], [0, false]);
  assert.deepEqual(await measure(), { small: [], sideways: 0 });
  await shot("phone-triage");

  // 3. An account's card: a decision and the bar of «Отменить» across the screen, its words on one or two lines.
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  await page.getByRole("button", { name: /Открыть счёт BBVA/u }).click();
  const table = page.getByRole("table", { name: "Предложенные переводы" });
  await table.getByRole("button", { name: "Подтвердить" }).first().click();
  const bar = page.locator(".ledger-undo[data-shown]");
  await bar.getByRole("button", { name: "Отменить" }).waitFor();
  assert.deepEqual(await bar.evaluate(node => { const box = node.getBoundingClientRect(), text = node.querySelector(".ledger-undo-text").getBoundingClientRect();
    return { wide: box.width >= innerWidth - 40, inside: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight, lines: Math.round(text.height / 16) <= 2 }; }),
    { wide: true, inside: true, lines: true });
  assert.deepEqual(await measure(), { small: [], sideways: 0 });
  await shot("phone-undo");

  // 4. «Сроки» and «Перейти».
  await openSection(page, "Сроки");
  await sectionShown(page, "Сроки");
  assert.deepEqual(await measure(), { small: [], sideways: 0 });
  await page.getByRole("button", { name: "Перейти", exact: true }).click();
  await page.getByRole("dialog", { name: "Перейти" }).waitFor();
  assert.deepEqual(await measure(), { small: [], sideways: 0 });
  await shot("phone-goto");
  assert.deepEqual(errors, []);
});
