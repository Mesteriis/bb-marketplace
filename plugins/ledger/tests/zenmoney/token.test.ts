// Small slice 13, item 1: ZenMoney connected with a ready personal access token, without an application of the owner's
// own. The token is checked by one `/v8/diff` with timestamps only (now — an empty answer), kept in the Vault as
// `{access, refresh: null, expiresAt: null}` and never seen in the base, journal, logs, backups or answers. A refused
// token later asks for a new token. Synthetic data, a fake Vault and ZenMoney only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capture } from "../../src/adapters/bb/backup/snapshot.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type Status = { configured: boolean; connected: boolean; needsReconnect: boolean; method: string | null; lastError: string | null };
const tokenRef = "ledger-zenmoney:v1:token";

test("готовый токен: одна проверка /v8/diff только с метками времени, в Vault без обновления, подключено без приложения; токена нигде не видно", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  const token = env.zm.personalToken();
  const before = env.zm.requests.length;
  assert.deepEqual(await env.call("zenmoney.connectToken", { accessToken: token }), { connected: true });
  const asked = env.zm.requests.slice(before);
  assert.deepEqual(asked.map(row => [row.path, JSON.parse(row.body)]), [["/v8/diff/", { currentClientTimestamp: 1796810400, serverTimestamp: 1796810400 }]]);
  assert.deepEqual(JSON.parse(env.vault.secrets.get(tokenRef)!), { access: token, refresh: null, expiresAt: null });
  assert.deepEqual([...env.vault.secrets.keys()], [tokenRef]);
  const view = await env.call<{ status: Status }>("zenmoney.view");
  assert.deepEqual([view.status.configured, view.status.connected, view.status.needsReconnect, view.status.method], [false, true, false, "token"]);
  const counts = await env.call<{ created: number }>("zenmoney.sync");
  assert.equal(typeof counts.created, "number");
  const tables = env.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()
    .map(row => env.db.prepare(`SELECT * FROM "${String(row.name)}"`).all());
  const copy = capture(env.db as never, "2026-12-09T10:00:00.000Z", 50_000_000).toString("utf8");
  const visible = JSON.stringify([view, tables, env.harness.logEntries]) + copy;
  assert.equal(visible.includes(token), false, "токен виден");
});

test("готовый токен, который ZenMoney не принял: понятный отказ, ничего не сохранено; Vault недоступен — прежний отказ", async t => {
  const env = await zenmoneyServer(t);
  await assert.rejects(env.call("zenmoney.connectToken", { accessToken: "synthetic-wrong-token" }),
    (error: Error) => error.message === "ZenMoney не принял токен: проверьте его и вставьте снова." && !error.message.includes("synthetic-wrong"));
  assert.deepEqual([...env.vault.secrets.keys()], []);
  const view = await env.call<{ status: Status }>("zenmoney.view");
  assert.deepEqual([view.status.connected, view.status.method], [false, null]);
  env.vault.state.available = false;
  await assert.rejects(env.call("zenmoney.connectToken", { accessToken: env.zm.personalToken() }), { message: "Хранилище ключей Credential Vault недоступно." });
});

test("ZenMoney позже отказал токену: «вставьте новый токен», не «ключ приложения»; отключение удаляет токен", async t => {
  const env = await zenmoneyServer(t);
  await env.call("zenmoney.connectToken", { accessToken: env.zm.personalToken() });
  env.zm.expireAccess();
  await assert.rejects(env.call("zenmoney.sync"), { message: "ZenMoney не принял токен доступа: вставьте новый токен." });
  const view = await env.call<{ status: Status }>("zenmoney.view");
  assert.deepEqual([view.status.needsReconnect, view.status.lastError], [true, "ZenMoney не принял токен доступа: вставьте новый токен."]);
  await env.call("zenmoney.connectToken", { accessToken: env.zm.personalToken() });
  assert.deepEqual((await env.call<{ status: Status }>("zenmoney.view")).status.needsReconnect, false);
  await env.call("zenmoney.disconnect");
  assert.deepEqual([...env.vault.secrets.keys()], []);
});
