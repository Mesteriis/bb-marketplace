import assert from "node:assert/strict";
import { test } from "node:test";
import { maxAnswerBytes } from "../../src/adapters/bb/zenmoney/transport.ts";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = {
  status: { connected: boolean; needsReconnect: boolean; lastError: string | null; synced: boolean };
  decisions: { key: string; kind: string; current: { id: string; minor: string } | null; planned: { minor: string } | null }[];
};
const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
const serverTimestamp = (env: Awaited<ReturnType<typeof zenmoneyServer>>) =>
  JSON.parse(String(env.db.prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value)).serverTimestamp as number;

test("изменения и удаления: свободная операция обновляется и удаляется, связанная — «Требует решения»", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-04", outcome: 30, payee: "Zara" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-05", income: 50, outcome: 50, incomeAccount: "zm-rev-eur" });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-11-06", outcome: 9, payee: "Farmacia" });
  await env.call("zenmoney.sync");
  // The transfer is confirmed: its operations are now referenced.
  await env.call("accounts.confirmTransfer", { from: { account: env.accounts.bbva, id: `zm:${tx("3")}:out` },
    to: { account: env.accounts.revolut, id: `zm:${tx("3")}:in` } });
  // The owner labelled the pharmacy by hand.
  await env.call("personal.label", { operations: [{ account: env.accounts.bbva, id: `zm:${tx("4")}` }], category: "health" });

  env.zm.change("transaction", tx("1"), { outcome: 13.75, payee: "Mercadona Centro" });
  env.zm.change("transaction", tx("3"), { outcome: 55, income: 55 });
  env.zm.change("transaction", tx("2"), { deleted: true });
  env.zm.remove("transaction", tx("4"));
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 0, updated: 1, deleted: 1, decisions: 3, problems: 0, hold: 0, transfers: 0 });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => [row.id, row.minor, row.description]), [
    [`zm:${tx("1")}`, "-1375", "Mercadona Centro"],
    [`zm:${tx("3")}:out`, "-5000", "Перевод ZenMoney"],
    [`zm:${tx("4")}`, "-900", "Farmacia"],
  ]);
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual(view.decisions.map(row => [row.key, row.kind, row.current?.minor ?? null, row.planned?.minor ?? null]), [
    [`${tx("3")}:in`, "changed", "5000", "5500"],
    [`${tx("3")}:out`, "changed", "-5000", "-5500"],
    [tx("4"), "deleted", "-900", null],
  ]);
  // The deleted but labelled operation is out of the personal operations and the month's totals.
  const personal = await env.call<{ rows: { id: string }[] }>("personal.operations", { account: env.accounts.bbva });
  assert.deepEqual(personal.rows.map(row => row.id), [`zm:${tx("3")}:out`, `zm:${tx("1")}`]);
  await env.call("zenmoney.resolve", { key: `${tx("3")}:out`, action: "dismiss" });
  await env.call("zenmoney.resolve", { key: tx("4"), action: "dismiss" });
  await assert.rejects(env.call("zenmoney.resolve", { key: tx("4"), action: "dismiss" }), /Решение уже принято/u);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => row.key), [`${tx("3")}:in`]);
  // A repeat brings nothing back.
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, transfers: 0 });

  // A statement operation linked to ZenMoney: an amount change asks, a deletion only drops the link.
  const csv = ["id,date,amount,currency,description", "s1,2026-11-12,-20.00,EUR,FNAC"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content: csv });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content: csv, confirmation: plan.token });
  env.zm.transaction({ ...base, id: tx("5"), date: "2026-11-12", outcome: 20, payee: "Fnac" });
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 1, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, transfers: 0 });
  env.zm.change("transaction", tx("5"), { comment: "книги" });
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, transfers: 0 });
  env.zm.change("transaction", tx("5"), { outcome: 21 });
  assert.deepEqual((await env.call("zenmoney.sync") as { decisions: number }).decisions, 1);
  env.zm.remove("transaction", tx("5"));
  await env.call("zenmoney.sync");
  assert.deepEqual(env.operations(env.accounts.bbva).find(row => row.id === "s1"),
    { id: "s1", date: "2026-11-12", minor: "-2000", currency: "EUR", description: "FNAC" });
  assert.equal((await env.call<View>("zenmoney.view")).decisions.some(row => row.key === tx("5")), false);
});

test("подсказка тега: ниже правила и ручной разметки, источник «zenmoney»; владелец правит соответствие", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona", tag: ["tag-food"] });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-04", outcome: 8, payee: "Bar Pepe", tag: ["tag-cafe"] });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-05", outcome: 20, payee: "Lidl", tag: ["tag-food"] });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-11-06", outcome: 15, payee: "Tienda", tag: ["tag-fun"] });
  await env.call("zenmoney.sync");
  await env.call("personal.createRule", { id: "3b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111", match: { kind: "contains", text: "lidl" },
    action: { category: "home" } });
  const rule = await env.call<{ token: string }>("personal.previewRule", { id: "3b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111" });
  await env.call("personal.applyRule", { id: "3b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111", confirmation: rule.token });
  await env.call("personal.label", { operations: [{ account: env.accounts.bbva, id: `zm:${tx("2")}` }], category: "transport" });
  const tags = (await env.call<{ tags: { id: string; category: string | null; source: string }[] }>("zenmoney.view")).tags;
  assert.deepEqual(tags.map(row => [row.id, row.category, row.source]), [
    ["tag-cafe", "cafe", "name"], ["tag-fun", null, "name"], ["tag-food", "groceries", "name"],
  ]);
  await env.call("zenmoney.mapTag", { tag: "tag-fun", category: "entertainment" });
  const { rows } = await env.call<{ rows: { id: string; category: string | null; source: string }[] }>("personal.operations",
    { account: env.accounts.bbva });
  assert.deepEqual(rows.map(row => [row.id, row.category, row.source]), [
    [`zm:${tx("4")}`, "entertainment", "zenmoney"],
    [`zm:${tx("3")}`, "home", "rule"],
    [`zm:${tx("2")}`, "transport", "owner"],
    [`zm:${tx("1")}`, "groceries", "zenmoney"],
  ]);
});

test("токен: истекающий обновляется перед diff; 401 — обновление и повтор; отказ refresh — «Нужно переподключить», данные целы", async t => {
  const env = await zenmoneyServer(t, { expiresIn: 300 });
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const paths = () => env.zm.requests.map(row => `${row.path}${row.path === "/oauth2/token/" ? new URLSearchParams(row.body).get("grant_type") : ""}`);
  // Five minutes left: refreshed before the first diff.
  assert.deepEqual(paths(), ["/oauth2/token/authorization_code", "/oauth2/token/refresh_token", "/v8/diff/"]);
  env.zm.control.expiresIn = 86_400;
  await env.call("zenmoney.sync");
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona" });
  env.zm.expireAccess();
  await env.call("zenmoney.sync");
  assert.deepEqual(paths().slice(-3), ["/v8/diff/", "/oauth2/token/refresh_token", "/v8/diff/"]);
  assert.equal(env.operations(env.accounts.bbva).length, 1);

  env.zm.expireAccess();
  env.zm.control.refuseRefresh = true;
  const stamp = serverTimestamp(env);
  await assert.rejects(env.call("zenmoney.sync"), /Нужно переподключить ZenMoney/u);
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual([view.status.connected, view.status.needsReconnect, view.status.lastError], [true, true, "Нужно переподключить ZenMoney."]);
  const requests = env.zm.requests.length;
  await assert.rejects(env.call("zenmoney.sync"), /Нужно переподключить ZenMoney/u);
  await env.harness.behavior.runSchedule("zenmoney-sync");
  assert.equal(env.zm.requests.length, requests, "синхронизация стоит");
  assert.equal(serverTimestamp(env), stamp);
  assert.equal(env.operations(env.accounts.bbva).length, 1);
  // Connecting again clears the state.
  env.zm.control.refuseRefresh = false;
  assert.equal((await env.connect()).status, 200);
  assert.equal((await env.call<View>("zenmoney.view")).status.needsReconnect, false);
  await env.call("zenmoney.sync");
  // «Отключить» removes the tokens only.
  await env.call("zenmoney.disconnect");
  assert.deepEqual([...env.vault.secrets.keys()], ["ledger-zenmoney:v1:app"]);
  assert.equal(env.operations(env.accounts.bbva).length, 1);
  await assert.rejects(env.call("zenmoney.sync"), /ZenMoney не подключён/u);
});

test("ошибки: сеть, 500 и ответ больше 50 МБ не теряют serverTimestamp; одна синхронизация за раз; расписание", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  const stamp = serverTimestamp(env);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona" });
  env.zm.control.diffNetworkDown = true;
  await assert.rejects(env.call("zenmoney.sync"), /ZenMoney недоступен/u);
  assert.equal((await env.call<View>("zenmoney.view")).status.lastError, "ZenMoney недоступен.");
  env.zm.control.diffNetworkDown = false;
  env.zm.control.diffStatus = 500;
  await assert.rejects(env.call("zenmoney.sync"), /ZenMoney недоступен/u);
  env.zm.control.diffStatus = null;
  env.zm.control.pad = maxAnswerBytes;
  await assert.rejects(env.call("zenmoney.sync"), /Ответ ZenMoney больше 50 МБ/u);
  env.zm.control.pad = 0;
  assert.equal(serverTimestamp(env), stamp);
  env.zm.control.delayMs = 50;
  const first = env.call("zenmoney.sync");
  await assert.rejects(env.call("zenmoney.sync"), /Синхронизация ZenMoney уже идёт/u);
  await first;
  env.zm.control.delayMs = 0;
  const bodies = env.zm.requests.filter(row => row.path === "/v8/diff/").map(row => JSON.parse(row.body).serverTimestamp);
  assert.deepEqual(bodies.slice(-4), [stamp, stamp, stamp, stamp]);
  assert.equal((await env.call<View>("zenmoney.view")).status.lastError, null);
  const before = env.zm.requests.length;
  await env.harness.behavior.runSchedule("zenmoney-sync");
  assert.equal(env.zm.requests.length, before + 1);
});
