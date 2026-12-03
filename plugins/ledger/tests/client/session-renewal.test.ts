import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";

const origin = "http://127.0.0.1:48387";
const lifetime = 5 * 60_000;
const credential = "A".repeat(43);

/**
 * A synthetic Ledger server behind the client: `/owner/enter` (trusted BB) or `/owner/unlock` (key), session checks,
 * revocation and one protected RPC. `restart()` drops every session as a plugin reload does.
 */
async function harness(t: TestContext, mode: "trusted" | "key", serverBehindMs = 0) {
  const { createLedgerClient } = await import("../../src/adapters/bb/client/index.ts");
  const tokens = new Map<string, number>();
  const server = { enters: 0, unlocks: 0, rpcs: 0, down: 0 };
  const issue = () => {
    const token = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() - serverBehindMs + lifetime;
    tokens.set(token, Date.now() + lifetime);
    return Response.json({ token, expiresAt, scopes: ["registry"] });
  };
  const valid = (token: unknown) => typeof token === "string" && (tokens.get(token) ?? 0) > Date.now();
  const waits: number[] = [];
  const client = createLedgerClient({
    pluginId: "ledger-test", origin,
    wait: async (ms: number) => { waits.push(ms); },
    rpc: {
      async call(_method, ...[input]) {
        server.rpcs++;
        if (!valid((input as { token?: unknown }).token)) {
          throw new experimental_PluginRpcCallError({ code: "forbidden", message: "Требуется действующий доступ к Ledger." });
        }
        return "synthetic ledger data";
      },
    },
    async fetch(input, init) {
      const action = String(input).split("/owner/")[1];
      const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
      if (action === "enter") {
        server.enters++;
        if (server.down > 0) {
          server.down--;
          throw new TypeError("connection refused");
        }
        return mode === "trusted" ? issue() : new Response(null, { status: 404 });
      }
      if (action === "unlock") {
        server.unlocks++;
        return mode === "key" && bearer === credential ? issue() : Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (action === "session") return new Response(null, { status: valid(bearer) ? 204 : 403 });
      if (action === "revoke") {
        tokens.delete(bearer ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${action}`);
    },
  });
  t.after(() => client.reset());
  const snapshots: unknown[] = [];
  client.subscribe(() => snapshots.push(client.getSession()));
  return { client, server, snapshots, waits, restart: () => tokens.clear() };
}

test("доверенный режим: сеанс продлевается заранее, через 6 минут запросы идут, экрана «Сеанс завершён» нет", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, server, snapshots } = await harness(t, "trusted");
  const session = await client.enter();
  assert.ok(session);
  t.mock.timers.tick(4 * 60_000 + 30_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(server.enters, 2, "сеанс продлён до истечения");
  t.mock.timers.tick(90_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await client.call("registry.read"), "synthetic ledger data");
  assert.equal(client.getSession(), session, "снимок сеанса не меняется — экран и формы не пересоздаются");
  assert.equal(snapshots.includes(null), false);
});

test("доверенный режим: после сброса всех сеансов (перезагрузка плагина) запрос проходит после тихого входа", async t => {
  const { client, server, restart, snapshots } = await harness(t, "trusted");
  const session = await client.enter();
  restart();
  assert.equal(await client.call("registry.read"), "synthetic ledger data");
  assert.equal(server.enters, 2);
  assert.equal(client.getSession(), session);
  assert.equal(snapshots.includes(null), false);
});

test("доверенный режим: два параллельных запроса при сброшенном сеансе — один повторный вход", async t => {
  const { client, server, restart } = await harness(t, "trusted");
  await client.enter();
  restart();
  assert.deepEqual(await Promise.all([client.call("registry.read"), client.call("registry.read")]),
    ["synthetic ledger data", "synthetic ledger data"]);
  assert.equal(server.enters, 2);
});

test("доверенный режим: недоступный вход повторяется с нарастающей паузой, пока идут повторы — «переподключается»", async t => {
  const { client, server, restart, waits } = await harness(t, "trusted");
  await client.enter();
  restart();
  server.down = 3;
  const states: boolean[] = [];
  client.subscribe(() => states.push(client.isReconnecting()));
  assert.equal(await client.call("registry.read"), "synthetic ledger data");
  assert.deepEqual(waits, [500, 1000, 2000]);
  assert.equal(server.enters, 5);
  assert.equal(states.at(0), true);
  assert.equal(client.isReconnecting(), false);
  assert.ok(client.getSession());
});

test("вход по ключу: истёкший сеанс ведёт к экрану входа, без повторных входов", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, server, snapshots } = await harness(t, "key");
  assert.equal(await client.enter(), null);
  await client.unlock(credential);
  t.mock.timers.tick(lifetime + 1);
  assert.equal(client.getSession(), null);
  assert.equal(snapshots.at(-1), null);
  await assert.rejects(client.call("registry.read"), { code: "session_ended" });
  assert.deepEqual([server.enters, server.unlocks], [1, 1]);
});

test("вход по ключу: сброс сеансов на сервере ведёт к экрану входа один раз, без цикла", async t => {
  const { client, server, restart } = await harness(t, "key");
  await client.enter();
  await client.unlock(credential);
  restart();
  await assert.rejects(client.call("registry.read"), { code: "session_ended" });
  assert.equal(client.getSession(), null);
  assert.deepEqual([server.enters, server.unlocks, server.rpcs], [1, 1, 1]);
});

test("доверенный режим: токены принимаются и при расхождении часов браузера и сервера", async t => {
  // The server's clock is six minutes behind: every end it gives reads as already past in the browser.
  const { client, server, restart } = await harness(t, "trusted", 6 * 60_000);
  const session = await client.enter();
  assert.ok(session);
  restart();
  assert.equal(await client.call("registry.read"), "synthetic ledger data");
  assert.equal(client.getSession(), session);
  assert.equal(client.isReconnecting(), false);
  assert.equal(server.enters, 2);
});
