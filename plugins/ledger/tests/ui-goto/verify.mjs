// «Перейти» (docs/specs/2026-12-13-ui-goto-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): the button and ⌘K open the list, the arrows and Enter open a section, a contract
// is found by its client and chooses both, «/» while typing is a letter, Escape closes and the focus goes back, a key
// pressed with the focus outside Ledger opens nothing. 1440 and 390 px.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { openLedger, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const shots = process.env.LEDGER_GOTO_SHOTS;
const now = "2026-12-12T10:00:00Z";

test("перейти: раздел, договор, клавиши", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { post, rpc, unlock } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "business-test", name: "Учебное дело", timeZone: "UTC" });
  await rpc("registry.add", { token, kind: "client", id: "client-test", businessId: "business-test", name: "Synthetic Client" });
  await rpc("registry.add", { token, kind: "contract", id: "contract-test", clientId: "client-test", reference: "SC-2026-01" });
  await rpc("registry.add", { token, kind: "client", id: "client-other", businessId: "business-test", name: "Second Client" });
  await post("/owner/revoke", token);

  const { page, errors } = await openLedger(t, { post, rpc, trusted: true, time: now }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sectionShown(page, "Обзор");
  const dialog = page.getByRole("dialog", { name: "Перейти" });
  const field = dialog.getByRole("combobox");
  const options = () => dialog.getByRole("option").evaluateAll(rows => rows.map(row => [row.getAttribute("aria-selected"), row.textContent]));
  if (shots) await mkdir(shots, { recursive: true });
  const shot = async name => { if (shots) await page.screenshot({ path: resolve(shots, `${name}.png`) }); };

  // 1. The button opens the list: the actions, then the sections; the field has the focus.
  const button = page.getByRole("button", { name: "Перейти", exact: true });
  assert.equal(await button.getAttribute("aria-keyshortcuts"), "Meta+K Control+K /");
  await button.click();
  await dialog.waitFor();
  assert.equal(await field.evaluate(node => node === document.activeElement), true);
  assert.deepEqual((await options()).slice(0, 3), [["true", "Новый счётДействие"], ["false", "ОбзорОбзор"], ["false", "ОчередьInbox"]]);
  // ⌘K again while the list is open stays in it.
  await page.keyboard.press("Meta+k");
  assert.equal(await dialog.isVisible(), true);
  await shot("goto-1440");

  // 2. Typed in the Latin layout by mistake, the arrows move, Enter opens the section.
  await field.fill("hfp");
  assert.deepEqual(await options(), [["true", "РазборInbox"]]);
  await field.fill("сч");
  // A title that starts with the query first, then those with a word that does.
  assert.deepEqual((await options()).map(row => row[1]), ["СчетаРабота и счета", "Новый счётДействие", "Банковские счетаФинансы"]);
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  assert.deepEqual((await options()).map(row => row[0]), ["false", "false", "true"]);
  await field.press("Enter");
  await dialog.waitFor({ state: "detached" });
  await sectionShown(page, "Банковские счета");
  // The focus is on the new section, not lost to the page.
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "MAIN");

  // 3. ⌘K opens it from the page; a contract is found by its client's name and chooses the client and the contract.
  await page.locator("main").focus();
  await page.keyboard.press("Meta+k");
  await dialog.waitFor();
  await field.fill("synth");
  assert.deepEqual(await options(), [["true", "Synthetic ClientКлиент"], ["false", "SC-2026-01Договор · Synthetic Client"]]);
  await dialog.getByRole("option", { name: /SC-2026-01/u }).click();
  await sectionShown(page, "Договоры");
  await page.getByText("SC-2026-01").first().waitFor();

  // An unsaved form: another client is opened only after the same question the context bar asks; «Отмена» keeps all.
  // A client opens «Клиенты» with the client chosen.
  await page.keyboard.press("Meta+k");
  await field.fill("synth");
  await field.press("Enter");
  await sectionShown(page, "Клиенты");
  await page.getByRole("button", { name: "Новый проект", exact: true }).click();
  await page.getByLabel("Название", { exact: true }).fill("Несохранённый проект");
  await page.keyboard.press("Meta+k");
  await field.fill("second");
  await field.press("Enter");
  const leave = page.getByRole("dialog", { name: "Несохранённые изменения" });
  await leave.waitFor();
  await leave.getByRole("button", { name: "Отмена", exact: true }).click();
  await sectionShown(page, "Клиенты");
  assert.equal(await page.getByLabel("Название", { exact: true }).inputValue(), "Несохранённый проект");
  await page.keyboard.press("Meta+k");
  await field.fill("second");
  await field.press("Enter");
  await leave.getByRole("button", { name: "Открыть без сохранения", exact: true }).click();
  await sectionShown(page, "Клиенты");
  assert.equal(await page.getByRole("region", { name: "Контекст расчётов" }).getByRole("combobox", { name: "Клиент", exact: true }).inputValue(), "client-other");

  // 4. Escape closes it and the focus goes back to the button that opened it.
  await button.click();
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await button.evaluate(node => node === document.activeElement), true);

  // 5. «/» opens it unless the owner types; nothing found says so.
  await page.locator("main").focus();
  await page.keyboard.press("/");
  await dialog.waitFor();
  await field.fill("zzz");
  await dialog.getByRole("status").getByText("Ничего не найдено.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // 6. With the focus outside Ledger (BB's own controls around it) the keys are BB's: nothing opens.
  await page.evaluate(() => { const outside = document.createElement("button"); outside.id = "bb-outside"; outside.textContent = "BB"; document.body.prepend(outside); outside.focus(); });
  await page.keyboard.press("Control+k");
  await page.keyboard.press("/");
  await page.waitForTimeout(300);
  assert.equal(await dialog.count(), 0);

  // 7. A narrow pane: the dialog fits.
  await page.setViewportSize({ width: 390, height: 800 });
  await button.click();
  await dialog.waitFor();
  assert.deepEqual(await dialog.evaluate(node => { const box = node.getBoundingClientRect(); return { inside: box.left >= 0 && box.right <= innerWidth, sideways: document.documentElement.scrollWidth - innerWidth }; }),
    { inside: true, sideways: 0 });
  await shot("goto-390");
  assert.deepEqual(errors, []);
});
