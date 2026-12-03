import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { z } from "zod";
import { registerExpenseRoutes } from "../../src/adapters/bb/expenses/routes.ts";
import { addProject, setup } from "../server/fixture.ts";

const projectId = "project-1";
const pdf = Buffer.from("%PDF-1.7\nsynthetic invoice\n%%EOF\n");
const expense = {
  projectId, id: "expense-1", supplier: "Учебный поставщик", category: "ai_subscription",
  date: "2026-11-30", minor: "4999", currency: "EUR", basis: "Подписка за ноябрь",
};

function fixture(t: TestContext) {
  const host = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => host.harness.lifecycle.dispose());
  const archive = registerExpenseRoutes(host.bb, ({ projectId, context }) =>
    projectId === "project-1" && context.experimental_caller.kind === "client", {
    telegramSession: () => "synthetic-session",
    authorizeTelegramThread: ({ projectId, threadId }) => projectId === "project-1" && threadId === "thread-1",
  });
  return { ...host, archive, call: host.harness.behavior.callRpc.bind(host.harness.behavior) };
}

test("BB-host сохраняет расход и оригинал, а локальное чтение возвращает точные байты и происхождение", async t => {
  const { call, archive, bb } = fixture(t);
  assert.deepEqual(await call("expense_save", expense), expense);
  assert.deepEqual(await call("expense_list", { projectId }), [expense]);
  const upload = {
    projectId, expenseId: expense.id, kind: "invoice", name: "invoice.pdf", content: pdf.toString("base64"),
    source: { kind: "telegram", chatId: "-100123", messageId: "42" },
  };
  const saved = await call("expense_original_upload", upload) as { id: string };
  assert.deepEqual(await call("expense_original_upload", upload), saved);
  const originals = [...archive.readOriginals(projectId)];
  assert.equal(originals.length, 1);
  assert.deepEqual(originals[0], {
    id: saved.id, projectId, expenseId: expense.id, kind: "invoice", name: "invoice.pdf",
    size: 33, format: "application/pdf", sha256: "6ec5cea761fd7ef7b4fa298d872b72b1dcda18febebe30a51660d250a81a1873",
    provenance: { kind: "telegram", chatId: "-100123", messageId: "42", verification: "manual" },
    bytes: pdf,
  });
  assert.deepEqual([...archive.readOriginals("project-2")], []);
  bb.storage.database().prepare<[Uint8Array]>("UPDATE ledger_expense_originals SET bytes=?").run(Buffer.alloc(33));
  assert.throws(() => [...archive.readOriginals(projectId)], /Нарушена целостность оригинала/);
});

test("расхождение привязки оригинала в SQLite блокирует запись резервного снимка", async t => {
  const { call, archive, bb } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), "ledger-expense-backup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const backupPath = join(directory, "backup.json");
  await call("expense_save", expense);
  const saved = await call("expense_original_upload", {
    projectId, expenseId: expense.id, kind: "receipt", name: "private-receipt.pdf",
    content: pdf.toString("base64"), source: { kind: "manual" },
  }) as { id: string };
  bb.storage.database().prepare<[string, string, string]>(`
    UPDATE ledger_expense_originals SET details=json_set(details, '$.expenseId', ?)
    WHERE project_id=? AND id=?
  `).run("missing-expense-private-id", projectId, saved.id);

  assert.throws(() => {
    const originals = [...archive.readOriginals(projectId)];
    writeFileSync(backupPath, JSON.stringify(originals));
  }, { name: "Error", message: "Нарушена целостность оригинала расхода." });
  assert.equal(existsSync(backupPath), false);
});

test("BB-host отказывает до обращения к источникам и не сохраняет неверную сумму или файл", async t => {
  const { call, archive, harness } = fixture(t);
  await assert.rejects(call("expense_save", { ...expense, projectId: "project-2" }), { code: "forbidden" });
  await assert.rejects(call("expense_list", { projectId }, {
    experimental_caller: { kind: "plugin", pluginId: "other-plugin" },
  }), { code: "forbidden" });
  await assert.rejects(call("expense_source_search", { projectId: "project-2", source: "mail", accountId: "account-1", query: "invoice" }), { code: "forbidden" });
  assert.equal(harness.inspection.sdk.callsTo("plugins.callRpc").length, 0);
  for (const minor of ["0", "-1", "4.99"]) {
    await assert.rejects(call("expense_save", { ...expense, minor }), { code: "invalid_input" });
  }
  await assert.rejects(call("expense_save", { ...expense, date: "2026-02-29" }), { code: "invalid_input" });
  await assert.rejects(call("expense_original_upload", {
    projectId, expenseId: expense.id, kind: "receipt", name: "x.pdf", content: pdf.toString("base64"), source: { kind: "manual" },
  }), { code: "not_found" });
  await call("expense_save", expense);
  await assert.rejects(call("expense_original_upload", {
    projectId, expenseId: expense.id, kind: "receipt", name: "x.pdf", content: "PHNjcmlwdD4=", source: { kind: "manual" },
  }), { code: "invalid" });
  assert.deepEqual([...archive.readOriginals(projectId)], []);
});

test("поиск Mail использует разрешённый RPC и сверяет выбранное вложение перед записью", async t => {
  const { call, archive, harness } = fixture(t);
  const hit = { id: "msg-1", accountId: "account-1", subject: "Учебный счёт", date: null };
  let granted = true;
  harness.sdk.stub("plugins.callRpc", async ({ pluginId, method, input, outputSchema }: {
    pluginId: string; method: string; input: unknown; outputSchema: { parse(value: unknown): unknown };
  }) => {
    assert.equal(pluginId, "makosh-mail");
    if (!granted) throw new Error("read grant revoked");
    if (method === "plugin_messages_search") {
      assert.deepEqual(input, { accountId: "account-1", query: "has:attachment invoice", limit: 20 });
      return outputSchema.parse({ messages: [hit], nextCursor: "next" });
    }
    assert.equal(method, "plugin_message_read");
    assert.deepEqual(input, { messageId: "msg-1" });
    return outputSchema.parse({ ...hit, attachments: [{ name: "invoice.pdf", type: "application/pdf", size: 33 }] });
  });

  assert.deepEqual(await call("expense_source_search", { projectId, source: "mail", accountId: "account-1", query: "invoice" }), {
    status: "results", messages: [hit], nextCursor: "next",
  });
  assert.deepEqual(await call("expense_mail_attachments", { projectId, accountId: "account-1", messageId: "msg-1" }), [
    { index: 0, name: "invoice.pdf", size: 33, type: "application/pdf" },
  ]);
  await call("expense_save", expense);
  const upload = {
    projectId, expenseId: expense.id, kind: "invoice", name: "invoice.pdf", content: pdf.toString("base64"),
    source: { kind: "mail", accountId: "account-1", messageId: "msg-1", attachmentIndex: 0 },
  };
  await assert.rejects(call("expense_original_upload", { ...upload, name: "other.pdf" }), { code: "invalid" });
  granted = false;
  await assert.rejects(call("expense_original_upload", upload), { code: "conflict" });
  assert.deepEqual([...archive.readOriginals(projectId)], []);
  granted = true;
  await call("expense_original_upload", upload);
  assert.deepEqual([...archive.readOriginals(projectId)][0]?.provenance, {
    kind: "mail", accountId: "account-1", messageId: "msg-1", attachmentIndex: 0, verification: "metadata_match",
  });
});

test("результат штатного инструмента Telegram возвращается в Ledger только из согласованного треда", async t => {
  const { call, harness } = fixture(t);
  const telegram = createFakePluginHost({ pluginId: "makosh-telegram" });
  t.after(() => telegram.harness.lifecycle.dispose());
  const scope = { chatId: "-100123", query: "счёт", dateFrom: "2026-11-01", dateTo: "2026-11-30" };
  const search = { projectId, source: "telegram", threadId: "thread-1", ...scope };
  const thread = { projectId, threadId: "thread-1" };
  const request = async (input = search) =>
    await call("expense_source_search", input) as { requestId: string; arguments: typeof scope; tool: string };
  const poll = (requestId: string) => call("expense_telegram_search_result", { projectId, requestId });
  const relay = (requestId: string, result: unknown, ctx = thread) => harness.behavior.callAgentTool(
    "ledger_expense_telegram_result", { requestId, result }, ctx,
  );
  const page = {
    messages: [{ id: "42", date: 1795996800, author: "Учебный автор", excerpt: "Текст вне Ledger" }],
    next: "a856502a-bf73-43e8-9035-d781aadd52d0",
  };
  harness.sdk.stub("threads.get", async ({ threadId }: { threadId: string }) => ({ id: threadId, projectId }));
  const dispatched: { search: { tool: string; arguments: typeof scope }; reply: { tool: string; requestId: string } }[] = [];
  harness.sdk.stub("threads.send", async ({ threadId, input }: { threadId: string; input: { text: string }[] }) => {
    assert.equal(threadId, thread.threadId);
    dispatched.push(JSON.parse(input[0]?.text.split("\n").at(-1) ?? ""));
    return { ok: true, delivery: "sent", messageSequence: 1 };
  });
  telegram.bb.agents.registerTool({
    name: "makosh_telegram_search_messages", description: "Синтетический поиск с проверкой доступа",
    parameters: z.object({ chatId: z.string(), query: z.string(), dateFrom: z.iso.date(), dateTo: z.iso.date() }),
    execute(input, context) {
      assert.equal(context.threadId, thread.threadId);
      return JSON.stringify(input.chatId === scope.chatId
        ? page : { error: "AI access is disabled for this Telegram conversation." });
    },
  });

  await assert.rejects(request({ ...search, threadId: "thread-no-grant" }), { code: "forbidden" });
  await assert.rejects(request({ ...search, dateTo: "2026-10-31" }), { code: "invalid_input" });
  assert.equal(harness.inspection.sdk.callsTo("threads.send").length, 0);
  const pending = await request();
  assert.equal(pending.tool, "makosh_telegram_search_messages");
  assert.deepEqual(pending.arguments, scope);
  const delivered = dispatched[0]!;
  assert.deepEqual(delivered, {
    search: { tool: "makosh_telegram_search_messages", arguments: scope },
    reply: { tool: "ledger_expense_telegram_result", requestId: pending.requestId },
  });
  assert.deepEqual(await poll(pending.requestId), { status: "pending" });
  assert.match(JSON.stringify(await relay(pending.requestId, page, { ...thread, threadId: "thread-other" })), /"isError":true/);
  assert.deepEqual(await poll(pending.requestId), { status: "pending" });
  const response = await telegram.harness.behavior.callAgentTool(delivered.search.tool, delivered.search.arguments, thread);
  assert.equal(typeof response, "string");
  await harness.behavior.callAgentTool(delivered.reply.tool, {
    requestId: delivered.reply.requestId, result: JSON.parse(response as string),
  }, thread);
  assert.deepEqual(await poll(pending.requestId), {
    status: "results", chatId: "-100123", verification: "thread_reported", messages: [{ id: "42", date: 1795996800 }],
    next: "a856502a-bf73-43e8-9035-d781aadd52d0",
  });

  const denied = await request({ ...search, chatId: "-100999" });
  const refusal = await telegram.harness.behavior.callAgentTool(denied.tool, denied.arguments, thread);
  await relay(denied.requestId, JSON.parse(refusal as string));
  assert.deepEqual(await poll(denied.requestId), { status: "unavailable" });
});

test("владелец сохраняет общий расход с IVA и читает оригинал через RPC", async t => {
  const { rpc: call, unlock, harness } = await setup(t);
  const token = await unlock();
  const pba = { projectId: "_general", id: "pba-26704188", supplier: "Gestoría", category: "accountant",
    date: "2026-10-31", minor: "8470", currency: "EUR", basis: "Абонентская плата за октябрь",
    vat: { baseMinor: "7000", rate: "21", vatMinor: "1470" } };
  await assert.rejects(call("expense_list", { projectId: "_general" }), { code: "forbidden" });
  assert.deepEqual(await call("expense_save", { token, ...pba }), pba);
  for (const [minor, vat] of [
    ["8470", { baseMinor: "7000", rate: "21", vatMinor: "1400" }],
    ["8470", { baseMinor: "70.00", rate: "21", vatMinor: "1470" }],
    ["8470", { baseMinor: "7000", rate: "22", vatMinor: "1470" }],
    ["9007199254740992", { baseMinor: "9007199254740992", rate: "21", vatMinor: "1" }],
  ] as const) {
    await assert.rejects(call("expense_save", { token, ...pba, id: "bad", minor, vat }), { code: "invalid" });
  }
  assert.deepEqual(await call("expense_list", { token, projectId: "_general" }), [pba]);
  const zero = { ...pba, id: "zero", minor: "9007199254740993",
    vat: { baseMinor: "9007199254740993", rate: "0", vatMinor: "0" } };
  assert.deepEqual(await call("expense_save", { token, ...zero }), zero);
  await addProject(call, token, projectId);
  assert.deepEqual(await call("expense_save", { token, ...expense }), expense);
  assert.deepEqual(await call("expense_list", { token, projectId }), [expense]);
  const selection = { token, projectId: "_general", expenseId: pba.id };
  const content = pdf.toString("base64");
  const metadata = await call("expense_original_upload", {
    ...selection, kind: "receipt", name: "invoice.pdf", content, source: { kind: "manual" },
  }) as { id: string };
  assert.deepEqual(await call("expense_original_list", selection), [metadata]);
  assert.deepEqual(await call("expense_original_get", { ...selection, originalId: metadata.id }),
    { original: metadata, contentBase64: content });
  // A general expense with a receipt carries no compensation until the owner marks it.
  const { rows } = await call("expenses.compensationLedger", { token, year: 2026 }) as { rows: { expense: { id: string }; compensation: unknown }[] };
  assert.deepEqual(rows.find(row => row.expense.id === pba.id)?.compensation, { state: "none" });

  const message = { id: "general-mail", accountId: "test-mail", subject: "Учебный счёт", date: null };
  harness.sdk.stub("plugins.callRpc", async ({ pluginId, method, input, outputSchema }: {
    pluginId: string; method: string; input: unknown; outputSchema: { parse(value: unknown): unknown };
  }) => {
    assert.equal(pluginId, "makosh-mail");
    if (method === "plugin_messages_search") {
      assert.deepEqual(input, { accountId: "test-mail", query: "has:attachment gestoría", limit: 20 });
      return outputSchema.parse({ messages: [message], nextCursor: null });
    }
    assert.equal(method, "plugin_message_read");
    assert.deepEqual(input, { messageId: "general-mail" });
    return outputSchema.parse({ ...message, attachments: [{ name: "invoice.pdf", size: 33, type: "application/pdf" }] });
  });
  const mailbox = { token, projectId: "_general", accountId: "test-mail" };
  assert.deepEqual(await call("expense_source_search", { ...mailbox, source: "mail", query: "gestoría" }),
    { status: "results", messages: [message], nextCursor: null });
  assert.deepEqual(await call("expense_mail_attachments", { ...mailbox, messageId: "general-mail" }),
    [{ index: 0, name: "invoice.pdf", size: 33, type: "application/pdf" }]);
  const mailOriginal = await call("expense_original_upload", { ...selection, kind: "invoice", name: "invoice.pdf", content,
    source: { kind: "mail", accountId: "test-mail", messageId: "general-mail", attachmentIndex: 0 } }) as { id: string };
  assert.deepEqual(await call("expense_original_get", { ...selection, originalId: mailOriginal.id }),
    { original: mailOriginal, contentBase64: content });
});
