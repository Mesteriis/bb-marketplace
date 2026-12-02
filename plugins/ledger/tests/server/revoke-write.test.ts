import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { setup } from "./fixture.ts";

const projectId = "synthetic-project";
const expenseId = "synthetic-expense";
const bytes = Buffer.from("%PDF-1.7\nSynthetic receipt\n%%EOF\n");
const expense = {
  projectId, id: expenseId, supplier: "Учебный поставщик", category: "other",
  date: "2026-11-12", minor: "2499", currency: "EUR", basis: "Учебный расход",
};
const upload = { projectId, expenseId, kind: "receipt", name: "test.pdf", content: bytes.toString("base64") };

function checkpoint() {
  let release: () => void = () => { throw new Error("Checkpoint is not initialized."); };
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}

test("production Mail upload does not persist a receipt after the session is revoked", async t => {
  const { harness, unlock, post, rpc } = await setup(t);
  const started = checkpoint();
  const resume = checkpoint();
  harness.sdk.stub("plugins.callRpc", async ({ pluginId, method }: { pluginId: string; method: string }) => {
    assert.equal(pluginId, "makosh-mail");
    assert.equal(method, "plugin_message_read");
    started.release();
    await resume.reached;
    return {
      id: "synthetic-message", accountId: "synthetic-account",
      attachments: [{ name: upload.name, type: "application/pdf", size: bytes.length }],
    };
  });

  const token = await unlock();
  await rpc("expense_save", { ...expense, token });
  const input = {
    ...upload, source: { kind: "mail", accountId: "synthetic-account", messageId: "synthetic-message", attachmentIndex: 0 },
  };
  const pending = rpc("expense_original_upload", { ...input, token });
  await Promise.race([started.reached, pending]);
  assert.equal((await post("/owner/revoke", token)).status, 204);
  resume.release();
  await assert.rejects(pending, { code: "forbidden" });
  const newToken = await unlock();
  const lookup = { projectId, expenseId, token: newToken };
  assert.deepEqual(await rpc("expenses.compensations", lookup), []);

  await rpc("expense_original_upload", { ...input, token: newToken });
  const saved = await rpc("expenses.compensations", lookup) as Array<{ receiptName: string; status: string }>;
  assert.deepEqual(saved.map(({ receiptName, status }) => ({ receiptName, status })), [
    { receiptName: upload.name, status: "pending" },
  ]);
});

function billingConfig(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "ledger-config-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "config.json");
  const contractId = "itq";
  writeFileSync(path, JSON.stringify({
    archive: "synthetic-archive", contractId, projectIds: [projectId],
    policies: [], jira: [], tax: [],
    calendar: { schema_version: 1, year: 2026, timezone: "Europe/Moscow", weekly_hours: 40,
      provenance: [{ title: "Synthetic", url: "https://example.test/calendar", checked_at: "2026-11-01" }], days: {} },
  }), { mode: 0o600 });
  return { path, contractId };
}

test("production billing close does not persist a version after the session is revoked", async t => {
  const { path, contractId } = billingConfig(t);
  const { bb, unlock, post, rpc } = await setup(t, undefined, path);
  const started = checkpoint();
  const resume = checkpoint();
  let pause = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/11/2026");
    if (pause) {
      started.release();
      await resume.reached;
    }
    return new Response('<ValCurs Date="30.11.2026" name="Synthetic">'
      + '<Valute ID="R01235"><CharCode>USD</CharCode><Nominal>1</Nominal><Name>USD</Name><Value>90,0000</Value></Valute>'
      + '<Valute ID="R01239"><CharCode>EUR</CharCode><Nominal>1</Nominal><Name>EUR</Name><Value>98,0000</Value></Valute></ValCurs>');
  });

  const token = await unlock();
  for (const row of [
    { kind: "business", id: "synthetic-business", name: "Synthetic business" },
    { kind: "client", id: "synthetic-client", businessId: "synthetic-business", name: "Synthetic client" },
    { kind: "contract", id: contractId, clientId: "synthetic-client", reference: "Synthetic contract",
      conversion: { kind: "cbr_surcharge", surcharge: "2", source: "Synthetic surcharge" } },
    { kind: "contractVersion", id: "synthetic-v1", contractId,
      version: 1, startsOn: "2026-11-01", source: "Synthetic policy" },
    { kind: "project", id: projectId, clientId: "synthetic-client", name: "Synthetic project",
      jiraInstance: "synthetic-jira", jiraProjectKey: "TEST" },
  ]) await rpc("registry.add", { ...row, token });
  await rpc("registry.setSettlement", { token, contractId, clientId: "synthetic-client",
    contour: "autonomo", currency: "EUR", accountId: "synthetic-bank" });
  await rpc("registry.add", { token, kind: "contract", id: "other-contract", clientId: "synthetic-client", reference: "Other contract",
    conversion: { kind: "cbr_surcharge", surcharge: "12", source: "Other contract" } });
  await rpc("registry.add", { token, kind: "contractVersion", id: "other-v1", contractId: "other-contract",
    version: 1, startsOn: "2026-11-30", source: "Other contract" });
  await rpc("registry.setSettlement", { token, contractId: "other-contract", clientId: "synthetic-client",
    contour: "autonomo", currency: "EUR", accountId: "other-bank" });
  const otherProject = "other-project";
  await rpc("registry.add", { token, kind: "project", id: otherProject, clientId: "synthetic-client",
    name: "Other project", jiraInstance: "synthetic-jira", jiraProjectKey: "OTHER" });
  for (const [id, project, minor] of [[contractId, projectId, "290000"], ["other-contract", otherProject, "330000"]]) {
    await rpc("registry.add", { token, kind: "rate", id, contractId: id, projectId: project, minor, currency: "RUB",
      unit: "hour", source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null });
  }
  const storage = bb.storage.database();
  createTimeStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  }).insert({
    id: "other-worklog", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: otherProject, contractId: "other-contract", taskId: "OTHER-1", jira: null },
    startedAt: "2026-11-12T08:00:00Z", seconds: 3600, comment: "",
  });
  await rpc("expense_save", { ...expense, token });
  const receipt = await rpc("expense_original_upload", { ...upload, token, source: { kind: "manual" } }) as { id: string };
  const scope = { contractId, month: "2026-11" };
  const selection = { ...scope, compensations: [{ projectId, expenseId, eurMinor: "2499",
    basis: "Synthetic compensation", originalIds: [receipt.id] }] };
  const preview = await rpc("billing.preview", { ...selection, token }) as { digest: string };
  const input = { ...selection, expectedDigest: preview.digest, expectedVersion: 0 };

  await assert.rejects(rpc("billing.close", { ...input, token }), { code: "conflict" });
  assert.equal(await rpc("billing.latest", { ...scope, token }), null);
  const other = { token, contractId: "other-contract", month: "2026-11", compensations: [] };
  await t.test("расход без ставки по второму договору недоступен в его расчёте", async () => {
    await assert.rejects(rpc("billing.preview", { ...other, compensations: selection.compensations }),
      { code: "invalid", message: "Для расхода нет ставки по этому договору на дату расхода." });
  });
  const general = { token, projectId: "_general", expenseId: "general-receipt" };
  await rpc("expense_save", { ...expense, token, projectId: general.projectId, id: general.expenseId,
    minor: "8470", vat: { baseMinor: "7000", rate: "21", vatMinor: "1470" } });
  const generalReceipt = await rpc("expense_original_upload", { ...upload, ...general, source: { kind: "manual" } }) as { id: string };
  const checks = await rpc("workspace.monthChecks", { token, contractId: other.contractId, month: other.month }) as
    { id: string; completed: boolean }[];
  assert.equal(checks.find(row => row.id === "expenses")?.completed, true);
  // A stray confirmed receipt in persisted data must not enter any contract overview.
  storage.prepare(`INSERT INTO ledger_confirmed_compensations VALUES
    ('_general', 'general-receipt', ?, '8470', 'EUR', '2026-11-30T00:00:00Z')`).run(generalReceipt.id);
  const otherPreview = await rpc("billing.preview", other) as { digest: string };
  await t.test("незавершённый чек первого договора не блокирует закрытие второго", async () => {
    const otherSaved = await rpc("billing.close", { ...other, expectedVersion: 0, expectedDigest: otherPreview.digest }) as
      { version: number; calculation: { totalEurMinor: string } };
    assert.equal(otherSaved.version, 1);
    assert.equal(otherSaved.calculation.totalEurMinor, "3000");
  });
  await rpc("registry.add", { token, kind: "rate", id: "shared", contractId: other.contractId, projectId,
    minor: "330000", currency: "RUB", unit: "hour", source: "Synthetic rate", startsOn: "2026-11-12", endsBefore: null });
  for (const id of [scope.contractId, other.contractId]) {
    const checks = await rpc("workspace.monthChecks", { token, contractId: id, month: scope.month }) as { id: string; completed: boolean }[];
    assert.equal(checks.find(row => row.id === "expenses")?.completed, true);
  }
  await rpc("expenses.confirmCompensation", { token, projectId, expenseId, receiptId: receipt.id, minor: "2499", currency: "EUR" });
  assert.deepEqual(await rpc("billing.overview", { ...scope, token }), {
    seconds: 0, servicesRubMinor: "0", compensationEurMinor: "0", compensationNeedsConversion: false,
  });

  await t.test("сводка второго договора исключает компенсацию первого", async () => {
    assert.deepEqual(await rpc("billing.overview", { token, contractId: other.contractId, month: other.month }), {
      seconds: 3600, servicesRubMinor: "330000", compensationEurMinor: "0", compensationNeedsConversion: false,
    });
  });

  async function choices(id: string, token: string) {
    const rows = await rpc("expenses.billingChoices", { token, contractId: id, month: scope.month }) as { expenseId: string; ambiguous: boolean }[];
    return rows.map(row => [row.expenseId, row.ambiguous]);
  }
  assert.deepEqual(await choices(scope.contractId, token), [["synthetic-expense", true]]);
  assert.deepEqual(await choices(other.contractId, token), [["synthetic-expense", true]]);
  pause = true;
  const pending = rpc("billing.close", { ...input, token });
  await Promise.race([started.reached, pending]);
  assert.equal((await post("/owner/revoke", token)).status, 204);
  resume.release();
  await assert.rejects(pending, { code: "forbidden" });
  const newToken = await unlock();
  assert.equal(await rpc("billing.latest", { ...scope, token: newToken }), null);

  const saved = await rpc("billing.close", { ...input, token: newToken }) as { version: number; calculation: { totalEurMinor: string } };
  assert.equal(saved.version, 1);
  assert.equal(saved.calculation.totalEurMinor, "2499");
  assert.deepEqual(await choices(other.contractId, newToken), []);
  assert.deepEqual(await choices(scope.contractId, newToken), [["synthetic-expense", false]]);
  await rpc("expense_save", { ...expense, token: newToken, id: "чек 12" });
  const legacy = await rpc("expense_original_upload", { ...upload, expenseId: "чек 12", token: newToken,
    source: { kind: "manual" } }) as { id: string };
  await rpc("expenses.confirmCompensation", { token: newToken, projectId, expenseId: "чек 12",
    receiptId: legacy.id, minor: "2499", currency: "EUR" });
  assert.deepEqual((await choices(scope.contractId, newToken)).sort(), [["synthetic-expense", false], ["чек 12", true]]);
});
