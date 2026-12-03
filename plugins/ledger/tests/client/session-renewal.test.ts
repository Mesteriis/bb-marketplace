import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";

const origin = "http://127.0.0.1:48387";
const lifetime = 5 * 60_000;
const credential = "A".repeat(43);

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  return { opened, open };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

/**
 * A synthetic Ledger server behind the client, as `owner-rpc.ts` answers: an invalid token is refused before the
 * handler with `sessionRefusedMessage`; `apply` changes state once per handler run. `before[method]` holds a request
 * before its token is checked, `during[method]` runs inside the handler after the change. `restart()` drops every
 * session as a plugin reload does.
 */
async function harness(t: TestContext, mode: "trusted" | "key", serverBehindMs = 0) {
  const { createLedgerClient } = await import("../../src/adapters/bb/client/index.ts");
  const tokens = new Map<string, number>();
  const server = { enters: 0, unlocks: 0, rpcs: 0, applied: 0, down: 0, failing: false, revoked: [] as string[] };
  const before: Record<string, Promise<void> | undefined> = {};
  const during: Record<string, (() => unknown) | undefined> = {};
  let enterGate: Promise<void> | undefined;
  let waitGate: Promise<void> | undefined;
  const issue = () => {
    const token = randomBytes(32).toString("base64url");
    tokens.set(token, Date.now() + lifetime);
    return Response.json({ token, expiresAt: Date.now() - serverBehindMs + lifetime, scopes: ["registry"] });
  };
  const valid = (token: unknown) => typeof token === "string" && (tokens.get(token) ?? 0) > Date.now();
  const waits: number[] = [];
  const client = createLedgerClient({
    pluginId: "ledger-test", origin,
    wait: async (ms: number) => {
      waits.push(ms);
      await waitGate;
    },
    rpc: {
      async call(method, ...[input]) {
        server.rpcs++;
        const hold = before[method];
        before[method] = undefined;
        await hold;
        if (!valid((input as { token?: unknown }).token)) {
          throw new experimental_PluginRpcCallError({ code: "forbidden", message: sessionRefusedMessage });
        }
        if (method === "apply") server.applied++;
        const effect = during[method];
        during[method] = undefined;
        await effect?.();
        return method === "apply" ? "applied" : "synthetic ledger data";
      },
    },
    async fetch(input, init) {
      const action = String(input).split("/owner/")[1];
      const bearer = new Headers(init?.headers).get("authorization")?.slice("Bearer ".length);
      if (action === "enter") {
        server.enters++;
        await enterGate;
        if (server.down > 0) {
          server.down--;
          throw new TypeError("connection refused");
        }
        if (server.failing) return new Response(null, { status: 500 });
        return mode === "trusted" ? issue() : new Response(null, { status: 404 });
      }
      if (action === "unlock") {
        server.unlocks++;
        return mode === "key" && bearer === credential ? issue() : Response.json({ error: "forbidden" }, { status: 403 });
      }
      if (action === "session") return new Response(null, { status: valid(bearer) ? 204 : 403 });
      if (action === "revoke") {
        server.revoked.push(bearer ?? "");
        tokens.delete(bearer ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected ${action}`);
    },
  });
  t.after(() => client.reset());
  const snapshots: unknown[] = [];
  client.subscribe(() => snapshots.push(client.getSession()));
  return {
    client, server, snapshots, waits, before, during,
    restart: () => tokens.clear(),
    holdEnter(value?: Promise<void>) { enterGate = value; },
    holdWait(value?: Promise<void>) { waitGate = value; },
  };
}

test("доверенный режим: сеанс продлевается заранее, через 6 минут запросы идут, экрана «Сеанс завершён» нет", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, server, snapshots } = await harness(t, "trusted");
  const session = await client.enter();
  assert.ok(session);
  t.mock.timers.tick(4 * 60_000 + 30_000);
  await settle();
  assert.equal(server.enters, 2, "сеанс продлён до истечения");
  t.mock.timers.tick(90_000);
  await settle();
  assert.equal(await client.call("read"), "synthetic ledger data");
  assert.equal(client.getSession(), session, "снимок сеанса не меняется — экран и формы не пересоздаются");
  assert.equal(snapshots.includes(null), false);
});

test("X5: продление во время изменяющего запроса — изменение применено один раз, прежний токен не отозван", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, server, during } = await harness(t, "trusted");
  await client.enter();
  t.mock.timers.tick(3 * 60_000);
  const inside = gate();
  during.apply = async () => {
    // The planned renewal fires while the change is in flight.
    t.mock.timers.tick(90_000);
    await settle();
    await inside.opened;
  };
  const pending = client.call("apply");
  await settle();
  await settle();
  assert.equal(server.enters, 2);
  inside.open();
  assert.equal(await pending, "applied");
  assert.equal(server.applied, 1);
  assert.deepEqual(server.revoked, [], "прежний токен живёт до своего срока");
});

test("X5: отказ после обработчика (сеансы сброшены во время изменения) — без повтора, понятное состояние, работа продолжается", async t => {
  const { client, server, during, restart } = await harness(t, "trusted");
  await client.enter();
  during.apply = () => {
    restart();
    throw new experimental_PluginRpcCallError({ code: "forbidden", message: "Требуется действующий доступ к Ledger." });
  };
  await assert.rejects(client.call("apply"), {
    code: "outcome_unknown", message: "Связь с Ledger прервалась во время операции. Проверьте результат, прежде чем повторять.",
  });
  assert.equal(server.applied, 1);
  assert.equal(await client.call("read"), "synthetic ledger data");
  assert.equal(server.applied, 1);
});

test("X5: успех, затем отказ подтверждения сеанса — результат отдаётся, изменение не повторяется", async t => {
  const { client, server, during, restart } = await harness(t, "trusted");
  const session = await client.enter();
  during.apply = () => restart();
  assert.equal(await client.call("apply"), "applied");
  assert.equal(server.applied, 1);
  assert.equal(client.getSession(), session);
  assert.equal(await client.call("read"), "synthetic ledger data");
});

test("доверенный режим: после сброса всех сеансов (перезагрузка плагина) запрос проходит после тихого входа", async t => {
  const { client, server, restart, snapshots } = await harness(t, "trusted");
  const session = await client.enter();
  restart();
  assert.equal(await client.call("read"), "synthetic ledger data");
  assert.equal(server.enters, 2);
  assert.equal(client.getSession(), session);
  assert.equal(snapshots.includes(null), false);
});

test("доверенный режим: два параллельных запроса при сброшенном сеансе — один повторный вход", async t => {
  const { client, server, restart } = await harness(t, "trusted");
  await client.enter();
  restart();
  assert.deepEqual(await Promise.all([client.call("read"), client.call("read")]),
    ["synthetic ledger data", "synthetic ledger data"]);
  assert.equal(server.enters, 2);
});

test("X4: отказ со старым токеном после продления повторяется с новым токеном без второго входа", async t => {
  const { client, server, restart, before } = await harness(t, "trusted");
  await client.enter();
  const a = gate();
  const b = gate();
  before.slowA = a.opened;
  before.slowB = b.opened;
  const first = client.call("slowA");
  const second = client.call("slowB");
  await settle();
  restart();
  a.open();
  assert.equal(await first, "synthetic ledger data");
  b.open();
  assert.equal(await second, "synthetic ledger data");
  assert.equal(server.enters, 2);
});

test("доверенный режим: недоступный вход повторяется с нарастающей паузой, пока идут повторы — «переподключается»", async t => {
  const { client, server, restart, waits } = await harness(t, "trusted");
  await client.enter();
  restart();
  server.down = 3;
  const states: boolean[] = [];
  client.subscribe(() => states.push(client.isReconnecting()));
  assert.equal(await client.call("read"), "synthetic ledger data");
  assert.deepEqual(waits, [500, 1000, 2000]);
  assert.equal(server.enters, 5);
  assert.equal(states.at(0), true);
  assert.equal(client.isReconnecting(), false);
  assert.ok(client.getSession());
});

test("ожидание входа ограничено: при ответах 500 запрос завершается понятной ошибкой", async t => {
  const { client, server, restart, waits } = await harness(t, "trusted");
  await client.enter();
  restart();
  server.failing = true;
  await assert.rejects(client.call("read"), { code: "reconnect_failed", message: "Ledger не отвечает. Повторите действие позже." });
  assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 120_000);
  assert.equal(client.isReconnecting(), false);
});

test("сброс во время паузы прерывает повторы без лишнего входа", async t => {
  const { client, server, restart, holdWait } = await harness(t, "trusted");
  await client.enter();
  restart();
  server.down = 1;
  const pause = gate();
  holdWait(pause.opened);
  const pending = client.call("read");
  await settle();
  await settle();
  const enters = server.enters;
  client.reset();
  pause.open();
  await assert.rejects(pending, { code: "session_ended" });
  await settle();
  assert.equal(server.enters, enters);
});

test("токен, полученный после сброса, отзывается", async t => {
  const { client, server, restart, holdEnter } = await harness(t, "trusted");
  await client.enter();
  restart();
  const entering = gate();
  holdEnter(entering.opened);
  const pending = client.call("read");
  await settle();
  await settle();
  client.reset();
  entering.open();
  await assert.rejects(pending, { code: "session_ended" });
  await settle();
  await settle();
  assert.equal(server.revoked.length, 1);
});

test("доверенный режим: токены принимаются и при расхождении часов браузера и сервера", async t => {
  // The server's clock is six minutes behind: every end it gives reads as already past in the browser.
  const { client, server, restart } = await harness(t, "trusted", 6 * 60_000);
  const session = await client.enter();
  assert.ok(session);
  restart();
  assert.equal(await client.call("read"), "synthetic ledger data");
  assert.equal(client.getSession(), session);
  assert.equal(client.isReconnecting(), false);
  assert.equal(server.enters, 2);
});

test("вход по ключу: истёкший сеанс ведёт к экрану входа, без повторных входов", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const { client, server, snapshots } = await harness(t, "key");
  assert.equal(await client.enter(), null);
  await client.unlock(credential);
  t.mock.timers.tick(lifetime + 1);
  assert.equal(client.getSession(), null);
  assert.equal(snapshots.at(-1), null);
  await assert.rejects(client.call("read"), { code: "session_ended" });
  assert.deepEqual([server.enters, server.unlocks], [1, 1]);
});

test("вход по ключу: сброс сеансов на сервере ведёт к экрану входа один раз, без цикла", async t => {
  const { client, server, restart } = await harness(t, "key");
  await client.enter();
  await client.unlock(credential);
  restart();
  await assert.rejects(client.call("read"), { code: "session_ended" });
  assert.equal(client.getSession(), null);
  assert.deepEqual([server.enters, server.unlocks, server.rpcs], [1, 1, 1]);
});
