import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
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
  const policy = { contractId: "itq", versionId: "synthetic-v1", source: "Synthetic policy",
    eurSurcharge: "2", surchargeSource: "Synthetic surcharge", issuanceChannel: "synthetic-channel" };
  writeFileSync(path, JSON.stringify({
    archive: "synthetic-archive", contractId: policy.contractId, projectIds: [projectId],
    policies: [{ startsOn: "2026-11-01", policy }], jira: [], tax: [],
    calendar: { schema_version: 1, year: 2026, timezone: "Europe/Moscow", weekly_hours: 40,
      provenance: [{ title: "Synthetic", url: "https://example.test/calendar", checked_at: "2026-11-01" }], days: {} },
  }), { mode: 0o600 });
  return { path, policy };
}

test("production billing close does not persist a version after the session is revoked", async t => {
  const { path, policy } = billingConfig(t);
  const { unlock, post, rpc } = await setup(t, undefined, path);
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
    { kind: "contract", id: policy.contractId, clientId: "synthetic-client", reference: "Synthetic contract" },
    { kind: "contractVersion", id: policy.versionId, contractId: policy.contractId,
      version: 1, startsOn: "2026-11-01", source: policy.source },
    { kind: "project", id: projectId, clientId: "synthetic-client", name: "Synthetic project",
      jiraInstance: "synthetic-jira", jiraProjectKey: "TEST" },
  ]) await rpc("registry.add", { ...row, token });
  await rpc("expense_save", { ...expense, token });
  const receipt = await rpc("expense_original_upload", { ...upload, token, source: { kind: "manual" } }) as { id: string };
  const scope = { contractId: policy.contractId, month: "2026-11" };
  const selection = { ...scope, compensations: [{ projectId, expenseId, eurMinor: "2499",
    basis: "Synthetic compensation", originalIds: [receipt.id] }] };
  const preview = await rpc("billing.preview", { ...selection, token }) as { digest: string };
  const input = { ...selection, expectedDigest: preview.digest, expectedVersion: 0 };

  await assert.rejects(rpc("billing.close", { ...input, token }), { code: "conflict" });
  assert.equal(await rpc("billing.latest", { ...scope, token }), null);
  await rpc("expenses.confirmCompensation", { token, projectId, expenseId, receiptId: receipt.id, minor: "2499", currency: "EUR" });
  assert.deepEqual(await rpc("billing.overview", { ...scope, token }), {
    seconds: 0, servicesRubMinor: "0", compensationEurMinor: "2499", compensationNeedsConversion: false,
  });

  pause = true;
  const pending = rpc("billing.close", { ...input, token });
  await Promise.race([started.reached, pending]);
  assert.equal((await post("/owner/revoke", token)).status, 204);
  resume.release();
  await assert.rejects(pending, { code: "forbidden" });
  const newToken = await unlock();
  assert.equal(await rpc("billing.latest", { ...scope, token: newToken }), null);

  const saved = await rpc("billing.close", { ...input, token: newToken }) as { version: number };
  assert.equal(saved.version, 1);
});
