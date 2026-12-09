import assert from "node:assert/strict";
import { test } from "node:test";
import { createZenmoneyConnection, ZenmoneyStateError } from "../../src/adapters/bb/zenmoney/connection.ts";
import { openZenmoneyStore } from "../../src/adapters/bb/zenmoney/store.ts";
import { zenmoneyTransport } from "../../src/adapters/bb/zenmoney/transport.ts";
import type { ZenmoneyApp, ZenmoneyToken, ZenmoneyVault } from "../../src/adapters/bb/zenmoney/vault.ts";
import { DatabaseSync } from "node:sqlite";
import { createFakeZenmoney, fakeApp } from "./fake.ts";
import { callbackRoute, zenmoneyServer } from "./server-fixture.ts";

const redirect = "http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback";

test("OAuth: ключи в хранилище, адрес authorize со state, возврат один раз, страница без секретов", async t => {
  const env = await zenmoneyServer(t);
  const before = await env.call<{ status: Record<string, unknown> }>("zenmoney.view");
  assert.deepEqual(before.status, { configured: false, connected: false, needsReconnect: false, running: false, redirectUri: redirect, callbackUri: redirect, redirectCustom: false,
    lastSyncAt: null, lastError: null, synced: false, hold: 0, lastTransfers: 0, transfersFailed: null, problems: [], method: null });
  await assert.rejects(env.call("zenmoney.connect"), /Сначала сохраните ключ и секрет/u);
  await env.call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  assert.deepEqual([...env.vault.secrets.keys()], ["ledger-zenmoney:v1:app"]);
  const { url } = await env.call<{ url: string }>("zenmoney.connect");
  const address = new URL(url);
  assert.equal(`${address.origin}${address.pathname}`, "https://api.zenmoney.ru/oauth2/authorize/");
  assert.deepEqual([...address.searchParams.keys()], ["response_type", "client_id", "redirect_uri", "state"]);
  assert.equal(address.searchParams.get("redirect_uri"), redirect);
  assert.match(address.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]{43}$/u);
  const back = env.zm.authorize(url);
  const page = await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${back.search}`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /ZenMoney подключён/u);
  assert.equal(page.headers.get("cache-control"), "no-store, max-age=0");
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/u);
  // The token request: form, code grant, the same redirect.
  const exchange = env.zm.requests.find(row => row.path === "/oauth2/token/");
  assert.equal(exchange?.headers["content-type"], "application/x-www-form-urlencoded");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange?.body)), { grant_type: "authorization_code", client_id: fakeApp.key,
    client_secret: fakeApp.secret, code: back.searchParams.get("code"), redirect_uri: redirect });
  assert.deepEqual([...env.vault.secrets.keys()], ["ledger-zenmoney:v1:app", "ledger-zenmoney:v1:token"]);
  // The same state again is refused, and so is an unknown one.
  const replay = await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${back.search}`);
  assert.equal(replay.status, 400);
  assert.match(await replay.text(), /Ссылка устарела или уже использована/u);
  assert.equal((await env.harness.behavior.fetchHttp("GET", `${callbackRoute}?code=x&state=unknown`)).status, 400);
  // No code (the owner refused on ZenMoney): refused, and the state is spent.
  const { url: second } = await env.call<{ url: string }>("zenmoney.connect");
  const state = new URL(second).searchParams.get("state") ?? "";
  assert.equal((await env.harness.behavior.fetchHttp("GET", `${callbackRoute}?error=access_denied&state=${state}`)).status, 400);
  assert.equal((await env.harness.behavior.fetchHttp("GET", `${callbackRoute}?code=late&state=${state}`)).status, 400);

  const view = await env.call<{ status: Record<string, unknown> }>("zenmoney.view");
  assert.deepEqual([view.status.configured, view.status.connected, view.status.method], [true, true, "oauth"]);
  // No secret anywhere the owner or a backup could see.
  const secrets = [fakeApp.key, fakeApp.secret, ...env.zm.issued];
  const visible = JSON.stringify([view, html, env.db.prepare("SELECT * FROM ledger_zenmoney_journal").all(),
    env.db.prepare("SELECT * FROM ledger_zenmoney_state").all(), env.harness.logEntries]);
  for (const secret of secrets) assert.equal(visible.includes(secret), false, `секрет виден: ${secret.slice(0, 12)}`);
});

test("OAuth: state привязан к сеансу владельца — после выхода возврат отклоняется", async t => {
  const env = await zenmoneyServer(t);
  await env.call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url } = await env.call<{ url: string }>("zenmoney.connect");
  await env.post("/owner/revoke", env.token);
  const page = await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${env.zm.authorize(url).search}`);
  assert.equal(page.status, 400);
  assert.equal(env.zm.requests.some(row => row.path === "/oauth2/token/"), false);
  assert.equal(env.vault.secrets.has("ledger-zenmoney:v1:token"), false);
});

function memoryVault(): ZenmoneyVault & { values: { app: ZenmoneyApp | null; token: ZenmoneyToken | null } } {
  const values = { app: fakeApp as ZenmoneyApp | null, token: null as ZenmoneyToken | null };
  return {
    values,
    app: async () => values.app,
    putApp: async value => { values.app = value; },
    token: async () => values.token,
    putToken: async value => { values.token = value; },
    removeToken: async () => { values.token = null; },
  };
}

function connectionAt(t: import("node:test").TestContext, clock: { now: number }, sessions = new Set(["session-1"])) {
  const zm = createFakeZenmoney();
  t.mock.method(globalThis, "fetch", zm.fetch());
  const db = new DatabaseSync(":memory:");
  const store = openZenmoneyStore({ exec: sql => db.exec(sql), prepare: sql => db.prepare(sql) as never });
  const vault = memoryVault();
  const connection = createZenmoneyConnection({ store, vault, transport: zenmoneyTransport(), redirectUri: redirect,
    sessionAlive: session => sessions.has(session), now: () => clock.now });
  return { zm, store, vault, connection };
}

test("OAuth: state живёт 10 минут", async t => {
  const clock = { now: 1_800_000_000_000 };
  const { zm, connection } = connectionAt(t, clock);
  const { url } = await connection.connect("owner", "session-1");
  clock.now += 10 * 60_000;
  const late = await connection.callback(new URL(`http://x/cb${zm.authorize(url).search}`));
  assert.equal(late.status, 400);
  const { url: fresh } = await connection.connect("owner", "session-1");
  clock.now += 9 * 60_000;
  assert.equal((await connection.callback(new URL(`http://x/cb${zm.authorize(fresh).search}`))).status, 200);
});

test("обновление токена: за 10 минут до истечения — refresh; отказ — «Нужно переподключить», данные целы", async t => {
  const clock = { now: Date.now() };
  const { zm, store, vault, connection } = connectionAt(t, clock);
  const { url } = await connection.connect("owner", "session-1");
  await connection.callback(new URL(`http://x/cb${zm.authorize(url).search}`));
  const first = vault.values.token!;
  assert.equal(first.expiresAt, clock.now + 86_400_000);
  assert.equal(await connection.accessToken(), first.access);
  clock.now += 86_400_000 - 9 * 60_000;
  const renewed = await connection.accessToken();
  assert.notEqual(renewed, first.access);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(zm.requests.at(-1)?.body)), { grant_type: "refresh_token",
    client_id: fakeApp.key, client_secret: fakeApp.secret, refresh_token: first.refresh });
  assert.equal(vault.values.token?.expiresAt, clock.now + 86_400_000);
  zm.control.refuseRefresh = true;
  await assert.rejects(connection.accessToken(true), (error: unknown) => error instanceof ZenmoneyStateError
    && error.message === "Нужно переподключить ZenMoney.");
  assert.deepEqual([store.state().needsReconnect, store.state().lastError], [true, "Нужно переподключить ZenMoney."]);
  assert.equal(vault.values.token?.access, renewed);
});
