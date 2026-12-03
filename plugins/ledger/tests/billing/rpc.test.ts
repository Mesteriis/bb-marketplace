import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerTimeRpc } from "../../src/adapters/bb/time/rpc.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { readItqOfficialRates } from "../../src/adapters/bb/billing-fx/cbr.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { openExpenseMarks } from "../../src/adapters/bb/expenses/marks.ts";
import type { z } from "zod";
import { billingSchemas } from "../../src/core/billing/contracts.ts";
import { registerBillingRoutes } from "../../src/adapters/bb/billing/routes.ts";
import { timeSchemas } from "../../src/core/time/contract.ts";
import type { RemoteWorklog } from "../../src/core/time/contract.ts";

test("BB-host рассчитывает, закрывает и хранит счета по договорам autónomo", async t => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const actor = { id: "owner", role: "owner" as const };
  const db = bb.storage.database();
  createImporter({ exec: sql => db.exec(sql), prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) }, ".");
  registerRegistryRoutes(bb, () => actor);
  let entries: RemoteWorklog[] = ["BE", "GOLD", "ALT", "WEB"].map(issue => ({
    issueKey: `${issue}-1`, instance: "jira", remoteId: issue, correlationId: null,
    updatedAt: 123, startedAt: "2026-11-02T08:00:00Z", seconds: 3600,
  }));
  registerTimeRpc(bb, {
    timeZone: "UTC",
    resolve: ({ jira }) => {
      if (!jira) return [];
      const projectId = jira.issueKey.split("-")[0].toLowerCase();
      const contractId = projectId === "web" ? "plain" : projectId === "alt" ? "second" : "itq";
      return [{ projectId, contractId, taskId: jira.issueKey, jira }];
    },
    jira: { list: async () => entries, submit: async () => { throw new Error("Сценарий только читает Jira"); } },
  });
  const calendar = async (month: string) => timeSchemas["time.calendar"].output.parse(
    await harness.behavior.callRpc("time.calendar", { view: "month", anchor: `${month}-01` }),
  );
  const workdays = {
    confirmed: true, source: "Синтетический рабочий календарь",
    days: Object.fromEntries(Array.from({ length: 30 }, (_, i) =>
      [`2026-11-${String(i + 1).padStart(2, "0")}`, i === 29])),
  };
  let xml: string | undefined;
  const octoberWorkdays = { ...workdays, days: Object.fromEntries(Array.from({ length: 31 }, (_, i) =>
    [`2026-10-${String(i + 1).padStart(2, "0")}`, i === 29])) };
  const readRates = (month: string) => readItqOfficialRates(month,
    xml === undefined ? null : month === "2026-10" ? octoberWorkdays : workdays,
    async () => new Response(xml));
  let calendarUnavailable = false;
  let calendarReads = 0;
  let rateReads = 0;
  const billing = registerBillingRoutes(bb, {
    archive: "test", resolveActor: ({ experimental_caller }) => experimental_caller.kind === "client" ? actor : null,
    readCalendar(month) {
      calendarReads++;
      if (calendarUnavailable) return Promise.reject(new Error("Календарь недоступен."));
      return calendar(month);
    },
    readRates(month) {
      rateReads++;
      return readRates(month);
    },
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
  const conversion = { kind: "cbr_surcharge", surcharge: "2", source: "Июльское соглашение" };
  for (const [contractId, contour, terms] of [
    ["itq", "autonomo", conversion],
    ["second", "autonomo", { kind: "cbr_surcharge", surcharge: "12", source: "И".repeat(2000) }],
    ["job", "employment", conversion],
    ["plain", "autonomo", { kind: "none" }],
    ["legacy", "autonomo", undefined],
    ["unconfigured", null, { kind: "none" }],
  ] as const) {
    await add({ kind: "contract", id: contractId, clientId: "client", reference: contractId, conversion: terms });
    if (contour) await harness.behavior.callRpc("registry.setSettlement", {
      contractId, clientId: "client", contour, accountId: `${contractId}-bank`, currency: contractId === "plain" ? "USD" : "EUR",
    });
  }
  await add({ kind: "contractVersion", id: "second-v1", contractId: "second", version: 1,
    startsOn: "2026-10-31", source: "Д".repeat(500) });
  await add({ kind: "contractVersion", id: "v-july", contractId: "itq", version: 1, startsOn: "2026-07-01", source: "Договор ITQ" });
  for (const [id, key, minor] of [["be", "BE", "290000"], ["gold", "GOLD", "320000"]]) {
    await add({ kind: "project", id, clientId: "client", name: key, jiraInstance: "jira", jiraProjectKey: key });
    await add({ kind: "rate", id, contractId: "itq", projectId: id, minor, currency: "RUB", unit: "hour",
      source: "Реестр", startsOn: "2026-10-01", endsBefore: null });
  }
  await add({ kind: "project", id: "alt", clientId: "client", name: "ALT", jiraInstance: "jira", jiraProjectKey: "ALT" });
  await add({ kind: "rate", id: "alt", contractId: "second", projectId: "alt", minor: "330000", currency: "RUB",
    unit: "hour", source: "Реестр", startsOn: "2026-11-01", endsBefore: null });

  const expenses = openExpenseStore(db);
  const originalBytes = Buffer.from("%PDF-1.4\nreceipt");
  expenses.save({ id: "ai", projectId: "be", category: "ai_subscription", supplier: "Service",
    date: "2026-11-10", minor: "1000", currency: "USD", basis: "Подписка" });
  const original = expenses.saveOriginal({ id: sha256("ai-original"), projectId: "be", expenseId: "ai",
    kind: "receipt", name: "receipt.pdf", format: "application/pdf", size: originalBytes.length,
    sha256: sha256(originalBytes), provenance: { kind: "manual", verification: "manual" } }, originalBytes);
  assert.ok(original);
  openExpenseMarks({ exec: sql => db.exec(sql), prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) })
    .save({ projectId: "be", expenseId: "ai" }, { compensation: { state: "due", clientId: "client" } });
  const selection = { ...scope, compensations: [{ projectId: "be", expenseId: "ai", eurMinor: "900",
    originalIds: [original.id], basis: "Согласовано 9 EUR" }] };
  await assert.rejects(call("billing.preview", selection), { code: "conflict" });
  const confirmation = await call("billing.confirmRates", { ...scope, snapshot: {
    date: "2026-11-30", source: "Подтверждённая выписка", calendarSource: "Согласованный календарь",
    baseCurrency: "RUB", reason: "Подтверждено бухгалтерией",
    rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } },
  } });
  const confirmed = { ...selection, confirmationId: confirmation.id };
  await assert.rejects(call("billing.preview", {
    ...confirmed, compensations: [{ ...selection.compensations[0], projectId: "_general", expenseId: "general" }],
  }), { code: "not_found", message: "Расход для компенсации не найден." });
  const preview = await call("billing.preview", confirmed);
  assert.ok(preview.calculation.kind === "calculated");
  assert.equal(preview.calculation.totalEurMinor, "7000");
  assert.equal(preview.calculation.compensations[0].originals[0].sha256, original.sha256);
  const first = await call("billing.close", { ...confirmed, expectedVersion: 0, expectedDigest: preview.digest });
  assert.ok(first.calculation.kind === "calculated");
  assert.equal(first.calculation.fx.status, "confirmed");
  assert.equal(first.calculation.fx.confirmedBy, "owner");
  const version = { ...scope, version: 1 };
  const draft = await call("billing.preparePdf", version);
  const draftBytes = Buffer.from(draft.contentBase64, "base64");
  assert.match(draftBytes.toString("ascii"), /^%PDF-/);
  assert.equal(draft.sha256, sha256(draftBytes));
  assert.match(draftBytes.toString("ascii"), /Total: EUR 70.00/u);
  const actualBytes = Buffer.from(draftBytes.toString("ascii").replace("Invoice draft", "Invoice copy!"));
  const actualBase64 = actualBytes.toString("base64");
  assert.notEqual(actualBase64, draft.contentBase64);
  const document = { ...version, name: "actual.pdf", number: "6", channel: "Makosh Ledger",
    issuedOn: "2026-12-01", reference: "receipt-6", contentBase64: actualBase64 };
  await assert.rejects(call("billing.attach", { ...document, kind: "signed" }), { code: "conflict" });
  await assert.rejects(call("billing.attach", { ...document, kind: "issued", channel: "other" }), { code: "invalid" });
  const issued = await call("billing.attach", { ...document, kind: "issued" });
  assert.deepEqual(await call("billing.attach", { ...document, kind: "issued" }), issued);
  const signed = await call("billing.attach", { ...document, kind: "signed", name: "signed.pdf" });
  assert.equal(signed.revision, 2);
  assert.equal((await call("billing.file", { ...version, revision: 1 })).contentBase64, actualBase64);
  assert.deepEqual([...billing.readOriginals()].map(item => item.metadata.kind), ["issued", "signed"]);

  entries = [{ ...entries[0], seconds: 7200 }, ...entries.slice(1)];
  const revision = { ...confirmed, compensations: [] };
  const changed = await call("billing.preview", revision);
  assert.ok(changed.calculation.kind === "calculated");
  assert.equal(changed.calculation.totalEurMinor, "9000");
  assert.equal(changed.savedVersion, 1);
  assert.notEqual(changed.digest, preview.digest);
  await assert.rejects(call("billing.close", { ...revision, expectedVersion: 1, expectedDigest: preview.digest }), { code: "conflict" });
  await call("billing.close", { ...revision, expectedVersion: 1, expectedDigest: changed.digest });
  const historical = (await call("billing.version", version)).calculation;
  assert.ok(historical.kind === "calculated");
  assert.equal(historical.totalEurMinor, "7000");

  const accessDenied = { code: "forbidden", message: "Расчёт месяца доступен только договорам autónomo." };
  for (const [method, input] of [
    ["billing.preview", { ...selection, compensations: [] }],
    ["billing.close", { ...selection, compensations: [], expectedVersion: 0, expectedDigest: preview.digest }],
    ["billing.overview", scope],
    ["billing.confirmRates", { ...scope, snapshot: {
      date: "2026-11-30", source: "Выписка", calendarSource: "Календарь", baseCurrency: "RUB", reason: "Подтверждение",
      rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } },
    } }],
    ["billing.latest", scope],
    ["billing.version", version],
    ["billing.preparePdf", version],
    ["billing.attach", { ...document, kind: "issued" }],
    ["billing.documents", version],
    ["billing.file", { ...version, revision: 1 }],
  ] as const) {
    await t.test(`${method} отклоняет трудовой договор`, async () => {
      await assert.rejects(call(method, { ...input, contractId: "job" }), accessDenied);
    });
  }

  await t.test("договор отсутствует либо не имеет расчётной настройки", async () => {
    for (const contractId of ["missing", "unconfigured"]) {
      await assert.rejects(call("billing.latest", { ...scope, contractId }), accessDenied);
    }
  });
  for (const [contractId, message] of [
    ["plain", "Условия договора не подтверждены."],
    ["legacy", "В договоре не выбрано правило пересчёта валюты."],
    ["unconfigured", "В договоре не настроены расчёты."],
  ]) {
    await t.test(`договор ${contractId} отклоняется до внешних вызовов`, async () => {
      calendarReads = 0;
      rateReads = 0;
      calendarUnavailable = true;
      try {
        await assert.rejects(call("billing.preview", { ...scope, contractId, compensations: [] }), { code: "conflict", message });
        assert.equal(calendarReads, 0);
        assert.equal(rateReads, 0);
      } finally {
        calendarUnavailable = false;
      }
    });
  }

  await t.test("договор без пересчёта проходит предпросмотр, закрытие, чтение и подготовку PDF без курса", async () => {
    await add({ kind: "project", id: "web", clientId: "client", name: "WEB", jiraInstance: "jira", jiraProjectKey: "WEB" });
    await add({ kind: "rate", id: "web", projectId: "web", contractId: "plain", currency: "USD", minor: "4550",
      unit: "hour", source: "Реестр", startsOn: "2026-11-01", endsBefore: null });
    for (const [version, startsOn] of [[1, "2026-10-01"], [2, "2026-11-30"], [3, "2026-12-01"]] as const) {
      await add({ kind: "contractVersion", id: `plain-v${version}`, contractId: "plain", version, startsOn, source: "Договор" });
    }
    const input = { ...scope, contractId: "plain", compensations: [] };
    rateReads = 0;
    await assert.rejects(call("billing.preview", {
      ...input, compensations: [{ ...selection.compensations[0], projectId: "missing-project" }],
    }), { code: "invalid", message: "Компенсации доступны только для договора в EUR." });
    const preview = await call("billing.preview", input);
    const calc = preview.calculation;
    assert.ok(calc.kind === "calculated_direct");
    assert.equal(calc.versionId, "plain-v2");
    assert.equal(calc.currency, "USD");
    assert.equal(calc.totalMinor, "4550");
    assert.equal(calc.lines[0]?.rates[0]?.seconds, 3600);
    const saved = await call("billing.close", { ...input, expectedVersion: 0, expectedDigest: preview.digest });
    assert.equal(saved.confirmationId, null);
    assert.deepEqual(saved.calculation, calc);
    const key = { contractId: "plain", month: "2026-11", version: 1 };
    assert.deepEqual(await call("billing.version", key), saved);
    assert.deepEqual(await call("billing.latest", { contractId: key.contractId, month: key.month }), saved);
    const draft = await call("billing.preparePdf", key);
    const pdf = Buffer.from(draft.contentBase64, "base64").toString("ascii");
    assert.match(pdf, /Invoice draft\)/);
    assert.match(pdf, /Total: USD 45\.50/);
    assert.doesNotMatch(pdf, /Rate date|EUR quote|surcharge|ITQ/);
    const attachment = await call("billing.attach", {
      ...key, kind: "issued", number: "7", name: "plain.pdf", issuedOn: "2026-12-01",
      channel: "Makosh Ledger", reference: "Синтетический выпуск", contentBase64: draft.contentBase64,
    });
    assert.equal(attachment.revision, 1);
    assert.deepEqual(await call("billing.documents", key), [attachment]);
    assert.deepEqual(await call("billing.overview", { contractId: key.contractId, month: key.month }), {
      seconds: 3600, servicesRubMinor: null, services: { currency: "USD", minor: "4550" },
      compensationEurMinor: null, compensationNeedsConversion: false,
    });
    assert.equal(rateReads, 0);
  });

  await t.test("второй договор рассчитывается по собственной ставке и надбавке", async t => {
    const second = { contractId: "second", month: "2026-11" };
    const manual = await call("billing.confirmRates", { ...second, snapshot: {
      date: "2026-11-30", source: "Выписка", calendarSource: "Календарь", baseCurrency: "RUB", reason: "Подтверждение",
      rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } },
    } });
    const input = { ...second, compensations: [], confirmationId: manual.id };
    const result = await call("billing.preview", input);
    assert.ok(result.calculation.kind === "calculated");
    assert.equal(result.calculation.totalEurMinor, "3000");
    assert.equal(result.calculation.contract.versionId, "second-v1");
    assert.equal(result.calculation.contract.surchargeSource, "И".repeat(2000));
    assert.equal(result.calculation.contract.source, "Д".repeat(500));
    assert.equal(result.savedVersion, 0);
    const saved = await call("billing.close", { ...input, expectedVersion: 0, expectedDigest: result.digest });
    assert.equal(saved.version, 1);
    assert.equal((await call("billing.latest", scope))?.version, 2);
    assert.deepEqual(await call("billing.overview", second), {
      seconds: 3600, servicesRubMinor: "330000", compensationEurMinor: null, compensationNeedsConversion: false,
    });
    await t.test("выставленный расход версии 1 защищён после закрытия версии 2 без него", async () => {
      await add({ kind: "rate", id: "shared-be", contractId: "second", projectId: "be", minor: "330000", currency: "RUB",
        unit: "hour", source: "Реестр", startsOn: "2026-11-10", endsBefore: null });
      await assert.rejects(call("billing.preview", { ...input, compensations: selection.compensations }),
        { code: "conflict", message: "Расход уже включён в другой расчёт." });
    });
  });

  await t.test("октябрь доступен для расчёта", async () => {
    const october = { contractId: "itq", month: "2026-10" };
    // Снимок передаётся через существующий шлюз официальных котировок.
    xml = '<ValCurs Date="30.10.2026" name="Rates">'
      + '<Valute ID="R01235"><CharCode>USD</CharCode><Nominal>1</Nominal><Name>USD</Name><Value>90,0000</Value></Valute>'
      + '<Valute ID="R01239"><CharCode>EUR</CharCode><Nominal>1</Nominal><Name>EUR</Name><Value>98,0000</Value></Valute>'
      + '</ValCurs>';
    const novemberEntries = entries;
    entries = [...entries, { ...entries[0], remoteId: "october-be", startedAt: "2026-10-02T08:00:00Z", seconds: 3600 }];
    try {
      const result = await call("billing.preview", { ...october, compensations: [] });
      assert.ok(result.calculation.kind === "calculated");
      assert.equal(result.calculation.totalEurMinor, "2900");
    } finally {
      entries = novemberEntries;
      xml = undefined;
    }
  });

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
      assert.ok(saved.calculation.kind === "calculated");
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
  const empty = { ...confirmed, compensations: [] };
  const withoutExpense = await call("billing.preview", empty);
  await call("billing.close", { ...empty, expectedVersion: 4, expectedDigest: withoutExpense.digest });
  for (const key of [{ contractId: "second", month: "2026-11" }, { contractId: "itq", month: "2026-10" }]) {
    await t.test(`выпущенный расход недоступен для ${key.contractId} ${key.month}`, async () => {
      await assert.rejects(call("billing.preview", { ...selection, ...key }),
        { code: "conflict", message: "Расход уже включён в другой расчёт." });
    });
  }

  await assert.rejects(harness.behavior.callRpc("registry.setSettlement", {
    clientId: "client", contractId: "itq", currency: "USD", accountId: "itq-bank", contour: "autonomo",
  }), { code: "invalid", message: "Для пересчёта по курсу ЦБ выберите валюту EUR." });

  await assert.rejects(call("billing.importedList", { contractId: "job" }), { code: "forbidden" });
  assert.deepEqual(await call("billing.importedList", { contractId: "plain" }), []);

  await harness.behavior.callRpc("registry.update", {
    kind: "contract", id: "plain", reference: "plain", clientId: "client", conversion: { kind: "none" }, importedArchive: "separate",
  });
  const archived = Buffer.from("%PDF-synthetic");
  const record = Buffer.from("{}");
  db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("separate", 2026, 9, "2026-10", "USD", "2500", record, sha256(record), archived, sha256(archived));
  const listed = await call("billing.importedList", { contractId: "plain" });
  assert.deepEqual(listed.map(row => [row.archive, row.number, row.minor]), [["separate", 9, "2500"]]);
  assert.deepEqual(await call("billing.importedList", {}), []);
  const fileKey = { contractId: "plain", archive: "separate", year: 2026, number: 9 };
  assert.equal(Buffer.from((await call("billing.importedFile", fileKey)).contentBase64, "base64").toString(), "%PDF-synthetic");
  await assert.rejects(call("billing.importedFile", { ...fileKey, contractId: "itq" }), { code: "forbidden" });
  await assert.rejects(harness.behavior.callRpc("registry.update", {
    kind: "contract", id: "plain", reference: "plain", clientId: "client", conversion,
  }), { code: "invalid", message: "Для пересчёта по курсу ЦБ выберите валюту EUR." });
  db.prepare("UPDATE ledger_registry_records SET body=json_set(body, '$.currency', 'USD') WHERE kind='settlement' AND id='itq'").run();
  assert.ok(await call("billing.version", version));
  rateReads = 0;
  for (const [method, input] of [["billing.preview", confirmed], ["billing.close", {
    ...confirmed, expectedVersion: 5, expectedDigest: withoutExpense.digest,
  }]] as const) {
    await assert.rejects(call(method, input), { code: "conflict", message: "Для пересчёта по курсу ЦБ выберите валюту EUR." });
  }
  assert.equal(rateReads, 0);

});
