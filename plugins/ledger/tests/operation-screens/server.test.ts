import assert from "node:assert/strict";
import { test } from "node:test";
import { addProject, setup } from "../server/fixture.ts";
import { prepareSnapshot } from "./snapshot.ts";

test("MacTower confirmation is bound to the mapping and to the current snapshot", async t => {
  const { root, work } = prepareSnapshot(t);
  const { rpc, unlock, post } = await setup(t, root);
  const token = await unlock();
  const mapping = { archive: "demo", connections: { source: "jira-first" } };
  const confirmation = async () => (await rpc("import.preview", { token, mapping }) as { token: string }).token;
  await assert.rejects(rpc("import.preview", { token, mapping, directory: root }), { code: "invalid" });
  const first = await confirmation();
  const apply = (value: string, input = mapping) => rpc("import.apply", { token, mapping: input, confirmation: value });
  assert.deepEqual((await rpc("import.source", { token }) as { source: { connections: string[] } }).source.connections, ["source"]);
  await assert.rejects(apply(first, { ...mapping, connections: { source: "jira-second" } }), { code: "conflict" });
  work.exec("UPDATE worklogs SET seconds=7200, updated_at=101");
  await assert.rejects(apply(first), { code: "conflict" });
  assert.deepEqual(await rpc("import.journal", { token }), []);
  const current = await confirmation();
  const saved = await apply(current);
  assert.deepEqual(await apply(current), saved);
  await assert.rejects(apply(current, { ...mapping, archive: "another" }), { code: "conflict" });
  assert.equal((await rpc("import.journal", { token }) as { token: string }[])[0].token, current);
  assert.equal((await post("/owner/revoke", token)).status, 204);
  await assert.rejects(apply(current), { code: "forbidden" });
});

test("original reads require a live session and exact project, expense and original IDs", async t => {
  const { rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const projectId = "demo-project";
  const expenseId = "demo-expense";
  await addProject(rpc, token, projectId);
  await rpc("expense_save", {
    token, projectId, id: expenseId, supplier: "Учебный поставщик", category: "other",
    date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебный чек",
  });
  const content = Buffer.from("%PDF-1.7\nSynthetic receipt\n%%EOF\n").toString("base64");
  const metadata = await rpc("expense_original_upload", {
    token, projectId, expenseId, kind: "receipt", name: "test.pdf", source: { kind: "manual" }, content,
  }) as { id: string };
  const lookup = { token, projectId, expenseId, originalId: metadata.id };
  assert.deepEqual(await rpc("expense_original_list", { token, projectId, expenseId }), [metadata]);
  assert.deepEqual(await rpc("expense_original_get", lookup), { original: metadata, contentBase64: content });
  assert.deepEqual(await rpc("expense_original_list", { token, projectId: "another", expenseId }), []);
  await assert.rejects(rpc("expense_original_get", { ...lookup, projectId: "another" }), { code: "not_found" });
  await assert.rejects(rpc("expense_original_get", { ...lookup, expenseId: "another" }), { code: "not_found" });
  await assert.rejects(rpc("expense_original_get", { ...lookup, originalId: "0".repeat(64) }), { code: "not_found" });
  assert.equal((await post("/owner/revoke", token)).status, 204);
  await assert.rejects(rpc("expense_original_get", lookup), { code: "forbidden" });
});
