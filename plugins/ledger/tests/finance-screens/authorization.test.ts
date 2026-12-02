import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

test("ответ прежнего сеанса и действие из прежнего контекста не доходят до панели", async () => {
  const { createFinanceRpc } = await import("../../src/adapters/bb/finance-screens/rpc.ts");
  let session = { scopes: ["archive"] as const, expiresAt: Date.now() + 100_000 };
  let calls = 0;
  let active = true;
  let resolveResponse!: (value: string) => void;
  const response = new Promise<string>(resolve => { resolveResponse = resolve; });
  const client = {
    getSession: () => session,
    subscribe: () => () => {},
    call: async () => { calls++; return response; },
  };
  const rpc = createFinanceRpc(client, session, "archive", () => active);
  const started = rpc("taxArchive.file", { id: "document-current" }, z.string());
  session = { ...session };
  resolveResponse("old");
  await assert.rejects(started, { code: "session_ended" });
  active = false;
  await assert.rejects(rpc("taxArchive.file", { id: "document-current" }, z.string()), { code: "session_ended" });
  assert.equal(calls, 1);
});

test("действие без области archive не вызывает RPC даже при действующем сеансе", async () => {
  const { createFinanceRpc } = await import("../../src/adapters/bb/finance-screens/rpc.ts");
  const session = { scopes: ["time"] as const, expiresAt: Date.now() + 100_000 };
  const rpc = createFinanceRpc({
    getSession: () => session, subscribe: () => () => {},
    call: async () => assert.fail("RPC был вызван без scope archive"),
  }, session, "archive", () => true);
  await assert.rejects(rpc("taxArchive.file", { id: "document-current" }, z.string()), { code: "forbidden" });
});
