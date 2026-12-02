import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTimeRpc } from "../../src/adapters/bb/time/rpc.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { readItqOfficialRates } from "../../src/adapters/bb/billing-fx/cbr.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import type { z } from "zod";
import { billingSchemas } from "../../src/core/billing/contracts.ts";
import { registerBillingRoutes } from "../../src/adapters/bb/billing/routes.ts";
import { timeSchemas } from "../../src/core/time/contract.ts";
import type { RemoteWorklog } from "../../src/core/time/contract.ts";

test("BB-host сохраняет расчёты и оригиналы, а октябрь читает из принятого архива", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const actor = { id: "owner", role: "owner" as const };
  const db = bb.storage.database();
  createImporter({ exec: sql => db.exec(sql), prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) }, ".");
  registerRegistryRoutes(bb, () => actor);
  let entries: RemoteWorklog[] = ["BE", "GOLD"].map(issue => ({
    issueKey: `${issue}-1`, instance: "jira", remoteId: issue, correlationId: null,
    updatedAt: 123, startedAt: "2026-11-02T08:00:00Z", seconds: 3600,
  }));
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: ({ jira }) => jira ? [{ projectId: jira.issueKey.startsWith("BE-") ? "be" : "gold",
      contractId: "itq", taskId: jira.issueKey, jira }] : [],
    jira: { list: async () => entries, submit: async () => { throw new Error("Сценарий только читает Jira"); } },
  });
  const calendar = async (month: string) => timeSchemas["time.calendar"].output.parse(
    await harness.behavior.callRpc("time.calendar", { view: "month", anchor: `${month}-01` }),
  );
  const policy = { contractId: "itq", versionId: "v-july", source: "Договор ITQ", eurSurcharge: "2",
    surchargeSource: "Июльское соглашение", issuanceChannel: "accounting" };
  const workdays = {
    confirmed: true, source: "Синтетический рабочий календарь",
    days: Object.fromEntries(Array.from({ length: 30 }, (_, i) =>
      [`2026-11-${String(i + 1).padStart(2, "0")}`, i === 29])),
  };
  let xml: string | undefined;
  const readRates = (month: string) => readItqOfficialRates(month, xml === undefined ? null : workdays,
    async () => new Response(xml));
  const billing = registerBillingRoutes(bb, {
    contractId: "itq", archive: "test", policy: () => policy, resolveActor: ({ experimental_caller }) => experimental_caller.kind === "client" ? actor : null,
    readCalendar: calendar, readRates,
    now: () => new Date("2026-12-01T10:00:00Z"),
  });
  async function call<K extends keyof typeof billingSchemas>(method: K, input: unknown): Promise<z.output<(typeof billingSchemas)[K]["output"]>> {
    return billingSchemas[method].output.parse(await harness.behavior.callRpc(method, input)) as z.output<(typeof billingSchemas)[K]["output"]>;
  }
  const scope = { contractId: "itq", month: "2026-11" };
  await assert.rejects(harness.behavior.callRpc("billing.latest", scope, {
    experimental_caller: { kind: "plugin", pluginId: "outside" },
  }), { code: "forbidden" });
  const add = (input: unknown) => harness.behavior.callRpc("registry.add", input);
  await add({ kind: "business", id: "business", name: "Autoname" });
  await add({ kind: "client", id: "client", businessId: "business", name: "ITQ" });
  await add({ kind: "contract", id: "itq", clientId: "client", reference: "ITQ" });
  await add({ kind: "contractVersion", id: "v-july", contractId: "itq", version: 1, startsOn: "2026-07-01", source: "Договор ITQ" });
  for (const [id, key, minor] of [["be", "BE", "290000"], ["gold", "GOLD", "320000"]]) {
    await add({ kind: "project", id, clientId: "client", name: key, jiraInstance: "jira", jiraProjectKey: key });
    await add({ kind: "rate", id, contractId: "itq", projectId: id, minor, currency: "RUB", unit: "hour",
      source: "Реестр", startsOn: "2026-11-01", endsBefore: null });
  }
  const expenses = openExpenseStore(db);
  const originalBytes = Buffer.from("%PDF-1.4\nreceipt");
  expenses.save({ id: "ai", projectId: "be", category: "ai_subscription", supplier: "Service",
    date: "2026-11-10", minor: "1000", currency: "USD", basis: "Подписка" });
  const original = expenses.saveOriginal({ id: sha256("ai-original"), projectId: "be", expenseId: "ai",
    kind: "receipt", name: "receipt.pdf", format: "application/pdf", size: originalBytes.length,
    sha256: sha256(originalBytes), provenance: { kind: "manual", verification: "manual" } }, originalBytes);
  assert.ok(original);
  const selection = { ...scope, compensations: [{ projectId: "be", expenseId: "ai", eurMinor: "900",
    originalIds: [original.id], basis: "Согласовано 9 EUR" }] };
  await assert.rejects(call("billing.preview", selection), { code: "conflict" });
  const confirmation = await call("billing.confirmRates", { ...scope, snapshot: {
    date: "2026-11-30", source: "Подтверждённая выписка", calendarSource: "Согласованный календарь",
    baseCurrency: "RUB", reason: "Подтверждено бухгалтерией",
    rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } },
  } });
  const confirmed = { ...selection, confirmationId: confirmation.id };
  const preview = await call("billing.preview", confirmed);
  assert.equal(preview.calculation.totalEurMinor, "7000");
  assert.equal(preview.calculation.compensations[0].originals[0].sha256, original.sha256);
  const first = await call("billing.close", { ...confirmed, expectedVersion: 0, expectedDigest: preview.digest });
  assert.equal(first.calculation.fx.status, "confirmed");
  assert.equal(first.calculation.fx.confirmedBy, "owner");
  const version = { ...scope, version: 1 };
  const draft = await call("billing.preparePdf", version);
  const draftBytes = Buffer.from(draft.contentBase64, "base64");
  assert.match(draftBytes.toString("ascii"), /^%PDF-/);
  assert.equal(draft.sha256, sha256(draftBytes));
  assert.match(draftBytes.toString("ascii"), /Total: EUR 70.00/u);
  const actualBytes = Buffer.from(draftBytes.toString("ascii").replace("Invoice draft - ITQ", "Issued invoice  ITQ"));
  const actualBase64 = actualBytes.toString("base64");
  assert.notEqual(actualBase64, draft.contentBase64);
  const document = { ...version, name: "actual.pdf", number: "6", channel: "accounting",
    issuedOn: "2026-12-01", reference: "receipt-6", contentBase64: actualBase64 };
  await assert.rejects(call("billing.attach", { ...document, kind: "signed" }), { code: "conflict" });
  await assert.rejects(call("billing.attach", { ...document, kind: "issued", channel: "other" }), { code: "invalid" });
  const issued = await call("billing.attach", { ...document, kind: "issued" });
  assert.deepEqual(await call("billing.attach", { ...document, kind: "issued" }), issued);
  const signed = await call("billing.attach", { ...document, kind: "signed", name: "signed.pdf" });
  assert.equal(signed.revision, 2);
  assert.equal((await call("billing.file", { ...version, revision: 1 })).contentBase64, actualBase64);
  assert.deepEqual([...billing.readOriginals()].map(item => item.metadata.kind), ["issued", "signed"]);

  entries = [{ ...entries[0], seconds: 7200 }, entries[1]];
  const changed = await call("billing.preview", confirmed);
  assert.equal(changed.calculation.totalEurMinor, "9900");
  assert.equal(changed.savedVersion, 1);
  assert.notEqual(changed.digest, preview.digest);
  await assert.rejects(call("billing.close", { ...confirmed, expectedVersion: 1, expectedDigest: preview.digest }), { code: "conflict" });
  await call("billing.close", { ...confirmed, expectedVersion: 1, expectedDigest: changed.digest });
  assert.equal((await call("billing.version", version)).calculation.totalEurMinor, "7000");

  const record = Buffer.from("{}");
  db.prepare("INSERT INTO imported_invoices VALUES (?, 2026, 5, '2026-10', 'EUR', '717500', ?, ?, ?, ?)")
    .run("test", record, sha256(record), draftBytes, sha256(draftBytes));
  const historical = await call("billing.historical", { ...scope, month: "2026-10" });
  assert.deepEqual([historical.servicesEurMinor, historical.compensationEurMinor, historical.totalEurMinor, historical.number],
    ["646000", "71500", "717500", 5]);
  assert.equal(historical.contentBase64, draft.contentBase64);
  await assert.rejects(call("billing.close", { ...scope, month: "2026-10", compensations: [], expectedVersion: 0,
    expectedDigest: preview.digest }), { code: "conflict" });

  await t.test("официальная котировка из XML сохраняет до 15 цифр до и после точки", async () => {
    const dailyXml = (eur: string) =>
      '<ValCurs Date="30.11.2026" name="Rates">'
      + '<Valute ID="R01235"><CharCode>USD</CharCode><Nominal>1</Nominal><Name>USD</Name><Value>90,0000</Value></Valute>'
      + `<Valute ID="R01239"><CharCode>EUR</CharCode><Nominal>1</Nominal><Name>EUR</Name><Value>${eur}</Value></Valute>`
      + '</ValCurs>';

    for (const [incoming, savedValue, expectedVersion, numerator, denominator] of [
      ["98,1234567890123", "98.1234567890123", 2, "1001234567890123", "10000000000000"],
      ["000000000000098,123456789012345", "000000000000098.123456789012345", 3, "100123456789012345", "1000000000000000"],
    ] as const) {
      xml = dailyXml(incoming);
      assert.equal((await readRates(scope.month)).status, "official");
      const official = await call("billing.preview", selection);
      await call("billing.close", { ...selection, expectedVersion, expectedDigest: official.digest });
      const saved = await call("billing.latest", scope);
      assert.equal(saved?.version, expectedVersion + 1);
      assert.equal(saved.calculation.fx.status, "official");
      assert.equal(saved.confirmationId, null);
      assert.equal(saved.calculation.fx.rates.EUR.value, savedValue);
      assert.deepEqual(saved.calculation.effectiveEurRate, { numerator, denominator });
      assert.equal(saved.calculation.totalEurMinor, "9889");
    }

    xml = dailyXml("98,1234567890123456");
    const rejected = await readRates(scope.month);
    assert.deepEqual(rejected, {
      status: "manual_confirmation_required", reason: "invalid_snapshot", date: "2026-11-30",
      source: "https://www.cbr.ru/scripts/XML_daily.asp?date_req=30/11/2026",
    });
    await assert.rejects(call("billing.preview", selection), { code: "conflict" });
    await assert.rejects(call("billing.confirmRates", { ...scope, snapshot: {
      date: "2026-11-30", source: "Выписка", calendarSource: workdays.source,
      baseCurrency: "RUB", reason: "Подтверждение",
      rates: { RUB: { nominal: 1, value: "1" }, USD: { nominal: 1, value: "90" },
        EUR: { nominal: 1, value: "98.1234567890123456" } },
    } }), { code: "invalid_input" });
    assert.equal((await call("billing.latest", scope))?.version, 4);
  });
});
