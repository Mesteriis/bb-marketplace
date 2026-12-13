// «Отмена вместо подтверждений» (docs/specs/2026-12-13-ui-undo-design.md) on the native-workspace stand (variables:
// tests/native-workspace/README.md): a transfer confirmed or refused on the account's card is done at once and offered
// back for ten seconds; «Отменить» makes the pair a plain proposal again; the offer goes by itself; a failed way back
// says why and can be tried again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openLedger, openSection, sectionShown, workspacePath } from "../native-workspace/stand.mjs";
import { setup } from "../server/fixture.ts";

const now = "2026-12-05T10:00:00Z";
const sepa = iban => ({ scheme: "sepa", iban, bic: "BBVAESMMXXX" });

test("отмена решения по переводу на карточке счёта", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  const { post, rpc, unlock } = await setup(t);
  const call = async (method, input = {}) => rpc(method, { token: await unlock(), ...input });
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
  await csv(business, ["a1,2026-12-01,-1000.00,EUR,Traspaso", "b1,2026-12-02,-250.00,EUR,Traspaso mensual"]);
  await csv(personal, ["a2,2026-12-01,1000.00,EUR,Traspaso", "b2,2026-12-02,250.00,EUR,Abono"]);
  const queued = async () => (await call("accounts.transferQueue")).pairs.map(pair => pair.from.id);
  const decided = async () => (await call("accounts.transfers")).decided.map(row => `${row.from.id}:${row.state}`).sort();
  const stand = { withdrawFails: false };
  const fail = method => method === "accounts.withdrawDecision" && stand.withdrawFails ? { code: "transport_error", message: "down" } : undefined;

  // The first pair was returned to the proposals by the owner before (linked by hand, then «Вернуть в предложенные»).
  const first = { from: { account: business, id: "a1" }, to: { account: personal, id: "a2" } };
  await call("accounts.linkTransfer", first);
  await call("accounts.returnTransfer", first);
  const returned = async () => (await call("accounts.transferQueue")).pairs.filter(pair => pair.returned).map(pair => pair.from.id);
  assert.deepEqual(await returned(), ["a1"]);

  const { page, errors } = await openLedger(t, { post, rpc, trusted: true, time: now, fail, clock: "install" }, workspacePath);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSection(page, "Банковские счета");
  await sectionShown(page, "Банковские счета");
  await page.getByRole("button", { name: "Открыть счёт BBVA •• 6789" }).click();
  const card = page.getByRole("region", { name: "Карточка счёта" });
  const table = card.getByRole("table", { name: "Предложенные переводы" });
  await table.waitFor();
  const undo = page.locator(".ledger-undo");
  // The other side of a pair is named as the account it is, not by its inner id.
  assert.deepEqual(await table.locator("tbody tr").first().locator("td").evaluateAll(cells => cells.slice(0, 2).map(cell => cell.textContent)),
    ["этот счёт · 01.12.2026", "Revolut •• 1332 · 01.12.2026"]);

  // 1. «Подтвердить» is done at once: no question; the bar offers it back.
  await table.getByRole("button", { name: "Подтвердить" }).first().click();
  await undo.getByText("Перевод подтверждён.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual([await queued(), await decided()], [["b1"], ["a1:confirmed"]]);
  // «Отменить»: the pair is a plain proposal again, nothing is left of the decision.
  await undo.getByRole("button", { name: "Отменить", exact: true }).click();
  await undo.getByText("Отменено.", { exact: true }).waitFor();
  assert.deepEqual([await queued(), await decided()], [["a1", "b1"], []]);
  // It was returned before the decision and is returned again: the ZenMoney sync still leaves it to the owner.
  assert.deepEqual(await returned(), ["a1"]);
  await table.getByRole("button", { name: "Подтвердить" }).nth(1).waitFor();

  // 2. «Отклонить», then the ten seconds pass: the decision stays, the bar goes.
  await table.getByRole("button", { name: "Отклонить" }).first().click();
  await undo.getByText("Пара отклонена: это не перевод.", { exact: true }).waitFor();
  await page.clock.fastForward(10_500);
  await undo.getByText("Пара отклонена: это не перевод.", { exact: true }).waitFor({ state: "detached" });
  assert.equal(await undo.getAttribute("data-shown"), null);
  assert.deepEqual(await decided(), ["a1:rejected"]);

  // 3. A way back that fails says why and is tried again.
  await table.getByRole("button", { name: "Подтвердить" }).first().click();
  await undo.getByText("Перевод подтверждён.", { exact: true }).waitFor();
  stand.withdrawFails = true;
  await undo.getByRole("button", { name: "Отменить", exact: true }).click();
  await undo.getByText(/^Не отменено: /u).waitFor();
  assert.deepEqual(await decided(), ["a1:rejected", "b1:confirmed"]);
  stand.withdrawFails = false;
  await undo.getByRole("button", { name: "Повторить отмену", exact: true }).click();
  await undo.getByText("Отменено.", { exact: true }).waitFor();
  assert.deepEqual(await decided(), ["a1:rejected"]);
  assert.deepEqual(errors, []);
});
