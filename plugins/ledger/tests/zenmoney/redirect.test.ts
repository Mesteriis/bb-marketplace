import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeApp } from "./fake.ts";
import { callbackRoute, zenmoneyServer } from "./server-fixture.ts";

const local = "http://127.0.0.1:38886/api/v1/plugins/makosh-ledger/http/zenmoney/callback";
const relay = "https://ledger-callback.example.ts.net:6361/zenmoney/callback";
type Status = { redirectUri: string; callbackUri: string; redirectCustom: boolean };

test("адрес возврата из заявки: в базе, идёт в authorize и в обмен кода; Ledger принимает браузер после 302", async t => {
  const env = await zenmoneyServer(t);
  const status = async () => (await env.call<{ status: Status }>("zenmoney.view")).status;
  assert.deepEqual([(await status()).redirectUri, (await status()).callbackUri, (await status()).redirectCustom], [local, local, false]);
  await assert.rejects(env.call("zenmoney.setRedirect", { redirectUri: "http://ledger-callback.example.ts.net/cb" }), /https/u);
  await assert.rejects(env.call("zenmoney.setRedirect", { redirectUri: "https://host/cb#x" }), /https/u);
  await env.call("zenmoney.setRedirect", { redirectUri: relay });
  assert.deepEqual([(await status()).redirectUri, (await status()).callbackUri, (await status()).redirectCustom], [relay, local, true]);
  assert.equal(JSON.parse(String(env.db.prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value)).redirectUri, relay);

  await env.call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url } = await env.call<{ url: string }>("zenmoney.connect");
  assert.equal(new URL(url).searchParams.get("redirect_uri"), relay);
  // ZenMoney sends the browser to the relay; the relay answers 302 to Ledger's own route with the same query.
  const back = env.zm.authorize(url);
  assert.equal(`${back.origin}${back.pathname}`, relay);
  const page = await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${back.search}`);
  assert.equal(page.status, 200);
  const exchange = env.zm.requests.find(row => row.path === "/oauth2/token/");
  assert.equal(new URLSearchParams(exchange?.body).get("redirect_uri"), relay);

  // Back to the default.
  await env.call("zenmoney.setRedirect", { redirectUri: null });
  assert.deepEqual([(await status()).redirectUri, (await status()).redirectCustom], [local, false]);
});

test("адрес возврата: смена после «Подключить» не ломает уже выданную ссылку", async t => {
  const env = await zenmoneyServer(t);
  await env.call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  await env.call("zenmoney.setRedirect", { redirectUri: relay });
  const { url } = await env.call<{ url: string }>("zenmoney.connect");
  await env.call("zenmoney.setRedirect", { redirectUri: null });
  const page = await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${env.zm.authorize(url).search}`);
  assert.equal(page.status, 200);
  assert.equal(new URLSearchParams(env.zm.requests.find(row => row.path === "/oauth2/token/")?.body).get("redirect_uri"), relay);
});
