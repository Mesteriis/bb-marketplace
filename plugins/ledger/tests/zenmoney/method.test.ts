// Tails, money 3 (small slice 13): the way Ledger is connected is what the owner did — OAuth or a ready token — not guessed
// from the token's shape (an OAuth answer without a refresh token and expiry was taken for a ready token and asked for a
// «новый токен»); and «ZenMoney» reads it without the Vault (each view went to the Vault; a locked one showed «Подключено»
// without a way). The state row keeps its earlier form (build 83de1809 reads it strictly). Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reconnectMessage } from "../../src/adapters/bb/zenmoney/connection.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type Status = { connected: boolean; needsReconnect: boolean; method: string | null; lastError: string | null };
const status = async (env: Awaited<ReturnType<typeof zenmoneyServer>>) => (await env.call<{ status: Status }>("zenmoney.view")).status;

test("OAuth без refresh и срока — способ «oauth»; ZenMoney отказал — «переподключить», не «вставьте новый токен»", async t => {
  const env = await zenmoneyServer(t);
  env.zm.control.bareToken = true;
  await env.connect();
  const stored = [...env.vault.secrets.values()].map(value => JSON.parse(value)).find(value => "access" in value);
  assert.deepEqual([stored.refresh, stored.expiresAt], [null, null]);
  assert.equal((await status(env)).method, "oauth");
  env.zm.control.diffStatus = 401;
  await assert.rejects(env.call("zenmoney.sync"), { message: reconnectMessage });
  const after = await status(env);
  assert.deepEqual([after.method, after.needsReconnect, after.lastError], ["oauth", true, reconnectMessage]);
});

test("Vault закрыт — «ZenMoney» показывает способ подключения: OAuth и готовый токен", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  env.vault.state.available = false;
  assert.deepEqual([(await status(env)).connected, (await status(env)).method], [true, "oauth"]);
  env.vault.state.available = true;
  await env.call("zenmoney.connectToken", { accessToken: env.zm.personalToken() });
  env.vault.state.available = false;
  assert.equal((await status(env)).method, "token");
  env.vault.state.available = true;
  await env.call("zenmoney.disconnect");
  env.vault.state.available = false;
  assert.equal((await status(env)).method, null);
});
