import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";

import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
const credential = "A".repeat(43);
const verifier = {
  sha256: "0f007385b6f9d4b7eeb2748605afe1a984a0a3bfa3f014d09e2a784ce9e5cd1a",
  scopes: ["registry", "expenses", "telegram"] as const,
};

function fixture(t: TestContext, config?: Parameters<typeof registerLedgerAccess>[1]) {
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger" });
  t.after(() => harness.lifecycle.dispose());
  const access = registerLedgerAccess(bb, config);
  const post = (path: string, header?: string) => harness.behavior.fetchHttp("POST", path, {
    headers: {
      "content-type": "application/json",
      ...(header === undefined ? {} : { authorization: `Bearer ${header}` }),
    },
    body: "{}",
  });
  async function unlock() {
    const response = await post("/owner/unlock", credential);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return await response.json() as { token: string; expiresAt: number; scopes: string[] };
  }
  return { access, bb, harness, post, unlock };
}

test("unconfigured and invalid unlock attempts never issue a session", async t => {
  const closed = fixture(t);
  const malformed = fixture(t, { ...verifier, sha256: "bad" });
  const ready = fixture(t, verifier);
  for (const response of [
    await closed.post("/owner/unlock", credential),
    await malformed.post("/owner/unlock", credential),
    await ready.post("/owner/unlock"),
    await ready.post("/owner/unlock", "B".repeat(42) + "A"),
  ]) {
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: "forbidden" });
  }
});

test("BB host throttles unsuccessful unlocks across callers until the window expires", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { harness, post, unlock } = fixture(t, verifier);
  const wrongCredential = "B".repeat(42) + "A";

  // A successful unlock does not consume the failure budget.
  await unlock();
  for (const invalid of [undefined, "malformed", wrongCredential, wrongCredential, wrongCredential]) {
    assert.equal((await post("/owner/unlock", invalid)).status, 403);
  }

  const blocked = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${wrongCredential}`,
      "x-forwarded-for": "192.0.2.42",
    },
    body: "{}",
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after"), "60");
  assert.equal(blocked.headers.get("cache-control"), "no-store");
  assert.deepEqual(await blocked.json(), { error: "too_many_unlock_attempts" });

  t.mock.timers.setTime(60_999);
  const stillBlocked = await post("/owner/unlock", credential);
  assert.equal(stillBlocked.status, 429);
  assert.equal(stillBlocked.headers.get("retry-after"), "1");

  t.mock.timers.setTime(61_000);
  assert.equal((await post("/owner/unlock", wrongCredential)).status, 403);
  await unlock();
});

test("direct RPC from a client requires a live session with the handler's scope", async t => {
  const { access, bb, harness, unlock } = fixture(t, verifier);
  let reads = 0;
  bb.rpc.register(defineRpcContract({
    registry: { input: z.object({ token: z.string().optional(), owner: z.boolean().optional() }), output: z.number() },
  }), {
    registry({ token }) {
      access.requireScope(token, "registry");
      return ++reads;
    },
  });
  const rpc = (input: unknown) => harness.behavior.callRpc("registry", input, { experimental_caller: { kind: "client" } });
  for (const input of [{ owner: true }, { token: credential }, { token: "B".repeat(42) + "A" }]) {
    await assert.rejects(() => rpc(input), { code: "forbidden" });
  }
  await assert.rejects(() => harness.behavior.callRpc("owner.unlock", { credential }), { code: "unknown_method" });
  assert.equal(reads, 0);

  const { token, scopes } = await unlock();
  assert.notEqual(token, credential);
  assert.deepEqual(scopes, ["registry", "expenses", "telegram"]);
  assert.equal(await rpc({ token }), 1);
  for (const scope of ["time", "archive", "git-backup"] as const) {
    assert.throws(() => access.requireScope(token, scope));
  }
});

test("expiry and revocation immediately remove scopes and Telegram thread grants", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { access, harness, post, unlock } = fixture(t, verifier);
  const { token, expiresAt } = await unlock();
  const binding = { projectId: "p1", threadId: "t1" };
  const signal = new AbortController().signal;
  assert.equal(expiresAt, 301_000);
  assert.equal(access.allowsTelegramThread(token, { ...binding, signal }), false);
  access.allowTelegramThread(token, binding);
  assert.equal(access.allowsTelegramThread(token, { ...binding, signal }), true);
  assert.throws(() => access.allowTelegramThread(token, { ...binding, threadId: "t2" }), { code: "forbidden" });
  assert.equal(access.allowsTelegramThread(token, { ...binding, threadId: "t2", signal }), false);
  assert.equal(access.allowsTelegramThread(token, { ...binding, projectId: "p2", signal }), false);
  assert.equal(access.allowsTelegramThread(token, { ...binding, signal: AbortSignal.abort() }), false);

  const second = await unlock();
  assert.equal(access.allowsTelegramThread(second.token, { ...binding, signal }), false);
  assert.equal((await post("/owner/revoke", token)).status, 204);
  assert.equal(access.allowsTelegramThread(token, { ...binding, signal }), false);
  assert.throws(() => access.requireScope(token, "expenses"));
  access.requireScope(second.token, "expenses");

  t.mock.timers.setTime(301_000);
  assert.throws(() => access.requireScope(second.token, "expenses"));
  const third = await unlock();
  await harness.lifecycle.dispose();
  assert.throws(() => access.requireScope(third.token, "registry"), { code: "forbidden" });
});

test("session check returns only a non-cacheable status for the current token", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const { access, post, unlock } = fixture(t, verifier);
  const { token } = await unlock();
  async function check(value: string | undefined, status: number) {
    const response = await post("/owner/session", value);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "");
  }
  await check(undefined, 403);
  await check(credential, 403);
  await check(token, 204);
  access.revokeAll();
  await check(token, 403);
  const fresh = await unlock();
  await check(fresh.token, 204);
  t.mock.timers.setTime(301_000);
  await check(fresh.token, 403);
});

test("trusted BB issues a scoped session only to a direct same-origin loopback request", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger" });
  t.after(() => harness.lifecycle.dispose());
  let peer: string | undefined = "127.0.0.1";
  const access = registerLedgerAccess({
    ...bb,
    http: {
      ...bb.http,
      route(method, path, handler, options) {
        bb.http.route(method, path, context => {
          Object.assign(context, { get: (name: string) => name === "bbTrustedRemoteAddress" ? peer : undefined });
          return handler(context);
        }, options);
      },
    },
  }, verifier, true);
  const local = "http://127.0.0.1:48387";
  const enter = (origin: string | undefined, target = local) => harness.behavior.fetchHttp("POST", target + "/owner/enter", {
    headers: { "content-type": "application/json", ...(origin === undefined ? {} : { origin }) },
    body: "{}",
  });
  const granted = await enter(local);
  assert.equal(granted.status, 200);
  assert.equal(granted.headers.get("cache-control"), "no-store");
  const { token } = await granted.json() as { token: string };
  assert.doesNotThrow(() => access.requireScope(token, "archive"));
  const oldUnlock = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(oldUnlock.status, 403);
  assert.equal((await enter(undefined)).status, 404);
  assert.equal((await enter("http://127.0.0.1:9999")).status, 404);
  assert.equal((await enter("https://remote.test", "https://remote.test")).status, 404);
  peer = "192.0.2.42";
  assert.equal((await enter(local)).status, 404);
  peer = undefined;
  assert.equal((await enter(local)).status, 404);
  assert.equal((await fixture(t).post("/owner/enter")).status, 404);
});
