import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

test("рабочий вход BB защищает регистрацию копий и поиск Telegram", async t => {
  const { rpc, unlock, post } = await setup(t);
  for (const [method, input] of [
    ["backup.status", {}],
    ["backup.save", {}],
    ["backup.readRestored", {}],
    ["expense_source_search", {}],
    ["registry.file", {}],
    ["expense_original_get", {}],
  ] as const) {
    await assert.rejects(rpc(method, input), { code: "forbidden" });
    await assert.rejects(rpc(method, { ...input, token: "B".repeat(42) + "A" }, {
      experimental_caller: { kind: "plugin", pluginId: "untrusted-synthetic-source" },
    }), { code: "forbidden" });
  }
  const token = await unlock();
  await assert.rejects(rpc("expense_source_search", {
    token, source: "telegram", projectId: "synthetic-project", threadId: "synthetic-thread",
    chatId: "-12345", query: "receipt", dateFrom: "2026-11-01", dateTo: "2026-11-30",
  }), { code: "forbidden" });
  assert.deepEqual(await rpc("backup.status", { token }), {
    status: { state: "idle" }, git: { state: "unavailable" }, target: { state: "unavailable" },
  });
  assert.equal((await post("/owner/revoke", token)).status, 204);
  await assert.rejects(rpc("backup.status", { token }), { code: "forbidden" });
});

test("Telegram возвращает метаданные, а сообщение агента не содержит полномочие или токен", async t => {
  const { rpc, unlock, harness } = await setup(t);
  const scope = { projectId: "synthetic-project", threadId: "synthetic-thread" };
  const handoffs: unknown[] = [];
  harness.sdk.stub("threads.get", async () => ({ id: scope.threadId, projectId: scope.projectId }));
  harness.sdk.stub("threads.send", async input => {
    handoffs.push(input);
    return { ok: true };
  });
  const token = await unlock();
  await rpc("telegram.bindThread", { token, ...scope });
  const { requestId } = await rpc("expense_source_search", {
    token, ...scope, source: "telegram", chatId: "-12345", query: "receipt",
    dateFrom: "2026-11-01", dateTo: "2026-11-30",
  }) as { requestId: string };
  const messages = [{ id: "26", date: 1795132800 }];
  const reply = await harness.behavior.callAgentTool("ledger_expense_telegram_result", {
    requestId, result: { messages, next: null },
  }, scope);
  assert.deepEqual(await rpc("expense_telegram_search_result", { token, projectId: scope.projectId, requestId }), {
    status: "results", chatId: "-12345", verification: "thread_reported", messages, next: null,
  });
  assert.equal(handoffs.length, 1);
  const emitted = JSON.stringify({ handoffs, reply });
  assert.equal(emitted.includes(token), false);
  assert.equal(emitted.includes("A".repeat(43)), false);
});
