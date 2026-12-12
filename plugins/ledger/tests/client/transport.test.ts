import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { experimental_PluginRpcCallError, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import { registerLedgerAccess } from "../../src/adapters/bb/access/index.ts";
import { createOwnerRpc } from "../../src/adapters/bb/composition/owner-rpc.ts";

const credential = "A".repeat(43);
const origin = "https://bb.example.test";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(t: TestContext, browserOrigin = origin) {
  const { createLedgerClient } = await import("../../src/adapters/bb/client/index.ts");
  const { bb, harness } = createFakePluginHost({ pluginId: "ledger-test" });
  t.after(() => harness.lifecycle.dispose());
  const access = registerLedgerAccess(bb, {
    sha256: createHash("sha256").update(credential).digest("hex"),
    scopes: ["registry"],
  });
  createOwnerRpc(bb, access).scoped("registry").rpc.register({
    "registry.read": { input: z.strictObject({}), output: z.string() },
  }, { "registry.read": () => "synthetic ledger data" });

  const urls: string[] = [];
  let sessionToken = "";
  let hold: (() => Promise<void>) | undefined;
  let holdUnlock: (() => Promise<void>) | undefined;
  let holdSessionCheck: (() => Promise<void>) | undefined;
  const revoked = deferred();
  let rpcError: unknown;
  let httpError: unknown;
  const rpc: PluginRpcClient = {
    async call(method, ...[input]) {
      urls.push(new URL("/api/v1/plugins/ledger-test/rpc/" + encodeURIComponent(method), origin).href);
      if (rpcError) throw rpcError;
      try {
        const response = await harness.behavior.callRpc(method, input);
        await hold?.();
        return response;
      } catch (error) {
        throw experimental_PluginRpcCallError.from(error);
      }
    },
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(new URL(String(input), browserOrigin), init);
    urls.push(request.url);
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.cache, "no-store");
    assert.equal(request.credentials, "same-origin");
    assert.equal(request.mode, "same-origin");
    assert.equal(request.headers.get("content-type"), "application/json");
    assert.equal(await request.clone().text(), "{}");
    if (httpError) throw httpError;
    const prefix = origin + "/api/v1/plugins/ledger-test/http";
    assert.ok(request.url.startsWith(prefix));
    const response = await harness.behavior.fetchHttp("POST", request.url.slice(prefix.length), {
      headers: Object.fromEntries(request.headers), body: await request.text(),
    });
    if (request.url.endsWith("/unlock") && response.ok) {
      sessionToken = (await response.clone().json() as { token: string }).token;
      await holdUnlock?.();
    }
    if (request.url.endsWith("/revoke")) revoked.resolve();
    if (request.url.endsWith("/session")) await holdSessionCheck?.();
    return response;
  };
  const client = createLedgerClient({ pluginId: bb.pluginId, rpc, origin: browserOrigin, fetch });
  t.after(() => client.reset());
  return {
    client, access, urls, rpc, revoked: revoked.promise, token: () => sessionToken,
    delay(run: () => Promise<void>) { hold = run; },
    delayUnlock(run: () => Promise<void>) { holdUnlock = run; },
    delaySessionCheck(run: () => Promise<void>) { holdSessionCheck = run; },
    failRpc(error: unknown) { rpcError = error; },
    failHttp(error: unknown) { httpError = error; },
  };
}

test("owner unlock and logout use the issued token only at the transport boundary", async t => {
  const messages: unknown[] = [];
  for (const method of ["debug", "info", "log", "warn", "error"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => messages.push(args));
  }
  const storage = new Proxy({}, {
    get() { assert.fail("browser storage accessed"); },
    set() { assert.fail("browser storage written"); },
  });
  const window = { localStorage: storage, sessionStorage: storage, indexedDB: storage, location: new URL(origin) };
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
  for (const name of ["localStorage", "sessionStorage", "indexedDB"] as const) {
    Object.defineProperty(globalThis, name, { value: storage, configurable: true });
  }
  t.after(() => {
    for (const name of ["window", "localStorage", "sessionStorage", "indexedDB"] as const) {
      Reflect.deleteProperty(globalThis, name);
    }
  });

  const { client, urls, token, rpc } = await setup(t);
  const snapshots: unknown[] = [];
  const unsubscribe = client.subscribe(() => snapshots.push(client.getSession()));
  await assert.rejects(client.call("registry.read"), { code: "session_ended" });
  await client.unlock(credential);
  assert.deepEqual(client.getSession()?.scopes, ["registry"]);
  assert.equal(await client.call("registry.read", { token: "caller-supplied" }), "synthetic ledger data");
  const savedToken = token();
  assert.match(savedToken, /^[\w-]{43}$/);
  await client.logout();
  assert.equal(client.getSession(), null);
  unsubscribe();
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[1], null);
  await assert.rejects(rpc.call("registry.read", { token: savedToken }), { code: "forbidden" });
  assert.deepEqual(urls.slice(0, 4), [
    origin + "/api/v1/plugins/ledger-test/http/owner/unlock",
    origin + "/api/v1/plugins/ledger-test/rpc/registry.read",
    origin + "/api/v1/plugins/ledger-test/http/owner/session",
    origin + "/api/v1/plugins/ledger-test/http/owner/revoke",
  ]);
  const observable = JSON.stringify({ urls, messages, snapshots, url: window.location.href });
  assert.ok(!observable.includes(savedToken) && !observable.includes(credential));
});

test("rate limit and transport errors expose only safe serialized fields", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { client, failHttp } = await setup(t);
  for (let attempt = 0; attempt < 5; attempt++) {
    await assert.rejects(client.unlock("B" + credential.slice(1)), { code: "forbidden" });
  }
  await assert.rejects(client.unlock(credential), error => {
    const { code, message, retryAfterSeconds } = JSON.parse(JSON.stringify(error));
    assert.deepEqual({ code, message, retryAfterSeconds }, {
      code: "too_many_unlock_attempts", message: "Слишком много попыток входа в Ledger.", retryAfterSeconds: 60,
    });
    return true;
  });
  failHttp(new Error(credential));
  await assert.rejects(client.unlock(credential), error => {
    assert.equal((error as Error).message, "Связь с Ledger недоступна.");
    assert.ok(!JSON.stringify(error).includes(credential));
    return true;
  });
});

for (const event of ["logout", "replacement", "revocation", "reset"] as const) {
  test(`late RPC response is discarded after ${event}`, async t => {
    const { client, access, delay, token, urls } = await setup(t);
    await client.unlock(credential);
    const oldToken = token();
    const arrived = deferred();
    const resume = deferred();
    delay(() => {
      arrived.resolve();
      return resume.promise;
    });
    const pending = client.call("registry.read");
    const rejected = assert.rejects(pending, { code: "session_ended" });
    await arrived.promise;

    if (event === "logout") await client.logout();
    if (event === "replacement") await client.unlock(credential);
    if (event === "reset") client.reset();
    if (event === "revocation") access.revokeAll();

    resume.resolve();
    await rejected;
    assert.equal(Boolean(client.getSession()), event === "replacement");
    if (event === "revocation") assert.deepEqual(urls, [
      origin + "/api/v1/plugins/ledger-test/http/owner/unlock",
      origin + "/api/v1/plugins/ledger-test/rpc/registry.read",
      origin + "/api/v1/plugins/ledger-test/http/owner/session",
    ]);
    if (event === "replacement") {
      assert.notEqual(token(), oldToken);
      assert.throws(() => access.requireScope(oldToken, "registry"), { code: "forbidden" });
      assert.equal(await client.call("registry.read"), "synthetic ledger data");
    }
  });
}

test("logout clears the local session even when server revocation fails", async t => {
  const { client, token, failHttp } = await setup(t);
  await client.unlock(credential);
  failHttp(new Error(token()));
  await assert.rejects(client.logout(), { code: "transport_error" });
  assert.equal(client.getSession(), null);
  await assert.rejects(client.call("registry.read"), { code: "session_ended" });
});

test("a successful session check cannot release data after a local reset", { timeout: 1_000 }, async t => {
  const { client, delaySessionCheck } = await setup(t);
  await client.unlock(credential);
  const checked = deferred();
  const deliver = deferred();
  delaySessionCheck(() => {
    checked.resolve();
    return deliver.promise;
  });
  const rejected = assert.rejects(client.call("registry.read"), { code: "session_ended" });
  await checked.promise;
  client.reset();
  deliver.resolve();
  await rejected;
});

test("a failed session check withholds a successful RPC result", async t => {
  const { client, token, failHttp } = await setup(t);
  await client.unlock(credential);
  failHttp(new Error(token()));
  await assert.rejects(client.call("registry.read"), { code: "transport_error" });
});

test("logout racing an unlock discards and revokes the late grant", async t => {
  const { client, access, token, delayUnlock, revoked } = await setup(t);
  const arrived = deferred();
  const resume = deferred();
  delayUnlock(() => {
    arrived.resolve();
    return resume.promise;
  });
  const rejected = assert.rejects(client.unlock(credential), { code: "session_ended" });
  await arrived.promise;
  await client.logout();
  resume.resolve();
  await rejected;
  await revoked;
  assert.equal(client.getSession(), null);
  assert.throws(() => access.requireScope(token(), "registry"), { code: "forbidden" });
});

test("expired sessions clear the snapshot and reject a late result", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, delay } = await setup(t);
  await client.unlock(credential);
  assert.equal(client.getSession()?.expiresAt, 1_800_000_300_000);
  const arrived = deferred();
  const resume = deferred();
  delay(() => {
    arrived.resolve();
    return resume.promise;
  });
  const rejected = assert.rejects(client.call("registry.read"), { code: "session_ended" });
  await arrived.promise;
  t.mock.timers.tick(300_000);
  assert.equal(client.getSession(), null);
  resume.resolve();
  await rejected;
});

test("SDK error messages, issues and unknown codes do not reach diagnostics", async t => {
  const { client, token, failRpc } = await setup(t);
  await client.unlock(credential);
  failRpc(new experimental_PluginRpcCallError({
    code: "invalid_input", message: token(), issues: [{ message: token(), path: [token()] }],
    serverCode: token(),
  }));
  await assert.rejects(client.call("registry.read"), error => {
    assert.deepEqual(JSON.parse(JSON.stringify(error)), {
      code: "invalid", message: "Данные не прошли проверку.",
    });
    assert.ok(!(error as Error).stack?.includes(token()));
    return true;
  });
  assert.ok(client.getSession());
});

test("unlock refuses to send credentials over a non-loopback HTTP origin", async t => {
  const { client, urls } = await setup(t, "http://bb.example.test");
  await assert.rejects(client.unlock(credential), { code: "transport_error" });
  assert.deepEqual(urls, []);
});

test("trusted entry requests a session without a key and supports an older BB response", async t => {
  const { createLedgerClient } = await import("../../src/adapters/bb/client/index.ts");
  let enabled = false;
  const client = createLedgerClient({
    pluginId: "ledger-test",
    origin: "http://127.0.0.1:48387",
    rpc: { async call() { throw new Error("Unexpected RPC"); } },
    async fetch(input, init) {
      assert.equal(String(input), "http://127.0.0.1:48387/api/v1/plugins/ledger-test/http/owner/enter");
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return enabled ? Response.json({ token: credential, expiresAt: Date.now() + 10_000, scopes: ["registry"] })
        : new Response(null, { status: 404 });
    },
  });
  t.after(() => client.reset());
  assert.equal(await client.enter(), null);
  assert.equal(client.getSession(), null);
  enabled = true;
  assert.deepEqual((await client.enter())?.scopes, ["registry"]);
  assert.deepEqual(client.getSession()?.scopes, ["registry"]);
});

test("an RPC refusal preserves a valid owner session", async t => {
  const { client, failRpc } = await setup(t);
  const session = await client.unlock(credential);
  failRpc(new experimental_PluginRpcCallError({ code: "forbidden", message: "Contract unavailable" }));
  await assert.rejects(client.call("registry.read"), { code: "forbidden" });
  assert.equal(client.getSession(), session);
  failRpc(undefined);
  assert.equal(await client.call("registry.read"), "synthetic ledger data");
});

test("an RPC refusal with revoked owner authorization clears the session", async t => {
  const { client, access, urls } = await setup(t);
  await client.unlock(credential);
  access.revokeAll();
  await assert.rejects(client.call("registry.read"), { code: "session_ended" });
  assert.equal(client.getSession(), null);
  assert.match(urls.at(-1) ?? "", /\/owner\/session$/);
});

test("первая страница списка опускает незаданный курсор до передачи в SDK", async t => {
  const { client, rpc } = await setup(t);
  await client.unlock(credential);
  const inputs: object[] = [];
  t.mock.method(rpc, "call", async (_method: string, { token, ...input }: Record<string, unknown>) => {
    assert.equal(typeof token, "string");
    inputs.push(input);
    return [];
  });
  await client.call("expense_original_list", { projectId: "demo", expenseId: "чек 12", after: undefined });
  await client.call("backup.readRestored", { targetId: "copy", after: undefined });
  await client.call("registry.journal", { after: 50, limit: 50 });
  assert.deepEqual(inputs, [
    { projectId: "demo", expenseId: "чек 12" }, { targetId: "copy" }, { after: 50, limit: 50 },
  ]);
});

test("a conflict keeps the server refusal reason outside the message and diagnostics", async t => {
  const { client, failRpc } = await setup(t);
  await client.unlock(credential);
  failRpc(new experimental_PluginRpcCallError({ code: "conflict", message: "Курс для расчёта отсутствует." }));
  await assert.rejects(client.call("registry.read"), error => {
    assert.equal((error as { reason?: string }).reason, "Курс для расчёта отсутствует.");
    assert.deepEqual(JSON.parse(JSON.stringify(error)), {
      code: "conflict", message: "Данные Ledger изменились. Обновите их и повторите действие.",
    });
    return true;
  });
  failRpc(new experimental_PluginRpcCallError({ code: "not_found", message: "Секретная подробность" }));
  await assert.rejects(client.call("registry.read"), error => {
    assert.equal((error as { reason?: string }).reason, undefined);
    return true;
  });
});

test("a server check refusal keeps its reason outside the message; an input schema refusal does not", async t => {
  const { client, failRpc } = await setup(t);
  await client.unlock(credential);
  failRpc(new experimental_PluginRpcCallError({ code: "invalid", message: "В выписке Santander нет операций." }));
  await assert.rejects(client.call("registry.read"), error => {
    assert.equal((error as { reason?: string }).reason, "В выписке Santander нет операций.");
    assert.deepEqual(JSON.parse(JSON.stringify(error)), { code: "invalid", message: "Данные не прошли проверку." });
    return true;
  });
  failRpc(new experimental_PluginRpcCallError({ code: "invalid_input", message: "Поле content" }));
  await assert.rejects(client.call("registry.read"), error => {
    assert.equal((error as { reason?: string }).reason, undefined);
    return true;
  });
});

test("a request in flight is counted by the client until its answer, a refused one too", async t => {
  const { client, delay, failRpc } = await setup(t);
  await client.unlock(credential);
  const answer = deferred();
  delay(() => answer.promise);
  const seen: number[] = [];
  const leave = client.inFlight.subscribe(() => seen.push(client.inFlight.count()));
  const read = client.call("registry.read", {});
  assert.equal(client.inFlight.count(), 1);
  answer.resolve();
  assert.equal(await read, "synthetic ledger data");
  assert.equal(client.inFlight.count(), 0);
  assert.deepEqual(seen, [1, 0]);

  delay(async () => undefined);
  failRpc(new experimental_PluginRpcCallError({ code: "invalid", message: "нет" }));
  await assert.rejects(client.call("registry.read", {}));
  assert.equal(client.inFlight.count(), 0);
  leave();
});
