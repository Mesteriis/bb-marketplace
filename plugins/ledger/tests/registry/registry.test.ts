import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createImporter } from "../../src/adapters/bb/import.ts";

async function setup(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  let db = bb.storage.database();
  createImporter({ exec: sql => db.exec(sql), prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) }, ".");
  db.exec(`
    INSERT INTO imported_invoices VALUES ('test',2026,5,'2026-10','EUR','717500',X'00','x',X'01','y');
    INSERT INTO imported_worklogs VALUES ('jira','1','test',100,1,NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO mactower_connections VALUES ('test','test','jira');
    INSERT INTO mactower_import_runs VALUES ('test','2026-10-31','{}');
  `);
  const tables = ["imported_invoices", "imported_worklogs", "mactower_connections", "mactower_import_runs"];
  const history = () => tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
  const before = history();
  const entry = async (host: typeof bb) => {
    db = host.storage.database();
    const { registerRegistryRoutes } = await import("../../src/adapters/bb/registry/routes.ts");
    registerRegistryRoutes(host, ({ experimental_caller: caller }) => {
      if (caller.kind === "client") return { id: "owner", role: "owner" };
      return caller.pluginId === "reader" ? { id: "reader", role: "reader" } : null;
    });
  };
  return { entry, bb, history, before, harness, database: () => db };
}

test("миграция сохраняет импорт; ставка выбирается по договору, проекту и дате", async t => {
  const { entry, bb, history, before, harness } = await setup(t);
  await entry(bb);
  let host = harness;
  const call = (method: string, input: unknown = null) => host.behavior.callRpc(`registry.${method}`, input);
  const add = (input: unknown) => call("add", input);
  await add({ kind: "business", id: "autoname", name: "Autoname" });
  await add({ kind: "client", id: "itq", name: "ITQ", businessId: "autoname" });
  await add({ kind: "client", id: "other", name: "Другой клиент", businessId: "autoname" });
  await add({ kind: "contract", id: "itq-contract", clientId: "itq", reference: "ITQ" });
  await add({ kind: "project", id: "be", clientId: "itq", name: "BE", jiraInstance: "jira", jiraProjectKey: "BE" });
  await add({ kind: "project", id: "gold", clientId: "itq", name: "Золотая запись", jiraInstance: "jira", jiraProjectKey: "GOLD" });
  const base = { kind: "rate", contractId: "itq-contract", currency: "RUB", unit: "hour", source: "Условия ITQ", endsBefore: null };
  await add({ ...base, id: "pending", projectId: "be", minor: "290000", startsOn: null });
  const rate = (projectId: string, on: string) => call("rateOn", { contractId: "itq-contract", projectId, on });
  assert.equal(await rate("be", "2026-10-01"), null);
  const be = { ...base, id: "be-rate", projectId: "be", minor: "290000", startsOn: "2026-11-01", endsBefore: "2026-12-01" };
  const gold = { ...base, id: "gold-rate", projectId: "gold", minor: "320000", startsOn: "2026-12-01" };
  await add({ kind: "project", id: "other-project", clientId: "other", name: "Другой",
    jiraInstance: "jira", jiraProjectKey: "OTHER" });
  await assert.rejects(add({ ...be, projectId: "other-project" }), { code: "invalid" });
  await assert.rejects(add({ ...be, startsOn: "2026-02-30" }), { code: "invalid_input" });
  await add(be);
  await add(gold);
  await assert.rejects(add({ ...be, id: "overlap", startsOn: "2026-11-30" }), { code: "conflict" });
  await assert.rejects(add({ ...be, id: "empty", minor: "0" }), { code: "invalid_input" });
  await assert.rejects(add({ ...be, id: "negative", minor: "-1" }), { code: "invalid_input" });
  assert.equal(await rate("be", "2026-10-31"), null);
  assert.deepEqual(await rate("be", "2026-11-01"), be);
  assert.equal(await rate("be", "2026-12-01"), null);
  assert.deepEqual(await rate("gold", "2026-12-01"), gold);
  await assert.rejects(call("closeRate", { id: "gold-rate", endsBefore: "2026-12-01" }), { code: "invalid" });
  await call("closeRate", { id: "gold-rate", endsBefore: "2027-01-01" });
  await assert.rejects(call("closeRate", { id: "gold-rate", endsBefore: "2027-02-01" }), { code: "conflict" });
  await add({ ...gold, id: "gold-next", startsOn: "2027-01-01", minor: "350000" });
  host = (await harness.lifecycle.reload(entry)).harness;
  t.after(() => host.lifecycle.dispose());
  assert.deepEqual(history(), before);
  assert.deepEqual(await rate("gold", "2026-12-01"), { ...gold, endsBefore: "2027-01-01" });
  assert.equal((await rate("gold", "2027-01-01") as { minor: string }).minor, "350000");
  const journal = await call("journal", { after: 10, limit: 1 }) as {
    items: Array<{ at: string; [key: string]: unknown }>; next: number | null;
  };
  assert.equal(journal.next, 11);
  assert.equal(journal.items.length, 1);
  const { at, ...change } = journal.items[0];
  assert.match(at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(change, {
    sequence: 11, actorId: "owner", kind: "rate", recordId: "gold-rate", action: "closeRate",
    // The rate's source is free text: not kept in the journal; the entry is read with the current record's (review 1 of the
    // second queue, finding 10).
    before: { ...gold, source: "Скрыто" }, after: { ...gold, endsBefore: "2027-01-01" },
  });
});

test("версии, подписанный оригинал, личные доходы и журнал защищены правами", async t => {
  const { entry, bb, harness } = await setup(t);
  await entry(bb);
  const call = (method: string, input: unknown, pluginId?: string) => harness.behavior.callRpc(`registry.${method}`, input,
    pluginId ? { experimental_caller: { kind: "plugin", pluginId } } : undefined);
  const add = (input: unknown) => call("add", input);
  await add({ kind: "business", id: "autoname", name: "Autoname" });
  await add({ kind: "client", id: "itq", name: "ITQ", businessId: "autoname" });
  await add({ kind: "contract", id: "itq-contract", clientId: "itq", reference: "ITQ" });
  const version = { kind: "contractVersion", id: "v1", contractId: "itq-contract", version: 1, startsOn: "2026-10-01", source: "Договор" };
  await add(version);
  await assert.rejects(add({ ...version, id: "duplicate" }), { code: "conflict" });
  await add({ ...version, id: "v2", version: 2, startsOn: "2026-11-01" });
  const file = { kind: "signedFile", id: "signed", versionId: "v1", name: "contract.pdf",
    contentType: "application/pdf", signedOn: "2026-10-02", contentBase64: "aGVsbG8=" };
  await assert.rejects(add({ ...file, contentBase64: "aGVsbG9=" }), { code: "invalid_input" });
  await add(file);
  const personal = { kind: "personalIncome", id: "salary", category: "salary", period: "2026-10",
    minor: "123456", currency: "EUR", source: "Начисление", receivedOn: null };
  await assert.rejects(call("add", personal, "reader"), { code: "forbidden" });
  await assert.rejects(call("add", { kind: "business", id: "fake", name: "Fake" }, "reader"), { code: "forbidden" });
  assert.equal((await call("list", { kind: "client" }, "reader") as { items: unknown[] }).items.length, 1);
  await add(personal);
  await add({ ...personal, id: "bonus", category: "bonus", receivedOn: "2026-11-01" });
  assert.deepEqual(await call("file", { id: "signed" }), { contentBase64: "aGVsbG8=" });
  assert.equal((await call("list", { kind: "signedFile" }) as { items: Array<Record<string, unknown>> }).items[0].sha256,
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  assert.deepEqual((await call("list", { kind: "personalIncome" }) as { items: unknown[] }).items,
    [personal, { ...personal, id: "bonus", category: "bonus", receivedOn: "2026-11-01" }]);
  await assert.rejects(call("list", { kind: "personalIncome" }, "reader"), { code: "forbidden" });
  await assert.rejects(call("file", { id: "signed" }, "reader"), { code: "forbidden" });
  await assert.rejects(call("journal", {}, "reader"), { code: "forbidden" });
  await assert.rejects(call("list", { kind: "client" }, "unknown"), { code: "forbidden" });
  const journal = await call("journal", {}) as { items: Array<{ actorId: string; recordId: string; action: string }> };
  assert.deepEqual(journal.items.map(({ actorId, recordId, action }) => [actorId, recordId, action]),
    ["autoname", "itq", "itq-contract", "v1", "v2", "signed", "salary", "bonus"]
      .map(id => ["owner", id, "add"]));
});

test("неудачная запись журнала откатывает оригинал и метаданные подписанного файла", async t => {
  const { entry, bb, database, harness } = await setup(t);
  await entry(bb);
  const add = (input: unknown) => harness.behavior.callRpc("registry.add", input);
  await add({ kind: "business", id: "autoname", name: "Autoname" });
  await add({ kind: "client", id: "itq", name: "ITQ", businessId: "autoname" });
  await add({ kind: "contract", id: "itq-contract", clientId: "itq", reference: "ITQ" });
  await add({ kind: "contractVersion", id: "v1", contractId: "itq-contract", version: 1,
    startsOn: "2026-10-01", source: "Договор" });
  database().exec(`CREATE TRIGGER reject_file_audit BEFORE INSERT ON ledger_registry_journal
    WHEN NEW.kind = 'signedFile' BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  const file = { kind: "signedFile", id: "signed", versionId: "v1", name: "contract.pdf",
    contentType: "application/pdf", signedOn: "2026-10-02", contentBase64: "aGVsbG8=" };
  await assert.rejects(add(file), { code: "handler_error" });
  assert.deepEqual(await harness.behavior.callRpc("registry.list", { kind: "signedFile" }), { items: [], next: null });
  database().exec("DROP TRIGGER reject_file_audit");
  await add(file);
  assert.deepEqual(await harness.behavior.callRpc("registry.file", { id: "signed" }), { contentBase64: "aGVsbG8=" });
});

test("расчётные настройки переживают перезапуск и находятся по договору и по счёту", async t => {
  const { entry, bb, history, before, harness } = await setup(t);
  await entry(bb);
  let host = harness;
  const call = (method: string, input: unknown, pluginId?: string) => host.behavior.callRpc(`registry.${method}`, input,
    pluginId ? { experimental_caller: { kind: "plugin", pluginId } } : undefined);
  const add = (input: unknown) => call("add", input);
  await add({ kind: "business", id: "office", name: "Офис" });
  await add({ kind: "client", id: "first", name: "Первый клиент", businessId: "office" });
  await add({ kind: "client", id: "second", name: "Второй клиент", businessId: "office" });
  await add({ kind: "contract", id: "job", clientId: "first", reference: "Трудовой договор" });
  await add({ kind: "contract", id: "services", clientId: "second", reference: "Услуги" });
  await add({ kind: "contract", id: "alternative", clientId: "second", reference: "Дополнительные услуги" });
  await add({ kind: "contract", id: "legacy", clientId: "first", reference: "Договор без настройки" });
  const fixtures = [
    { clientId: "first", contractId: "job", contour: "employment", currency: "RUB", accountId: "t-bank:01" },
    { clientId: "second", contractId: "services", contour: "autonomo", currency: "EUR", accountId: "bbva:02" },
    { clientId: "second", contractId: "alternative", contour: "autonomo", currency: "GBP", accountId: "other-bank:03" },
  ];
  for (const fixture of fixtures) assert.deepEqual(await call("setSettlement", fixture), fixture);

  await assert.rejects(call("setSettlement", { ...fixtures[0], clientId: "second" }), { code: "invalid" });
  await assert.rejects(call("setSettlement", { ...fixtures[1], accountId: "t-bank:01" }), { code: "conflict" });
  await assert.rejects(call("setSettlement", { ...fixtures[0], accountId: "" }), { code: "invalid_input" });
  await assert.rejects(call("setSettlement", { ...fixtures[0], accountId: "reader:01" }, "reader"), { code: "forbidden" });
  await assert.rejects(call("settlementByAccount", { accountId: "t-bank:01" }, "unknown"), { code: "forbidden" });
  assert.equal(await call("settlementForContract", { clientId: "second", contractId: "job" }), null);

  host = (await harness.lifecycle.reload(entry)).harness;
  t.after(() => host.lifecycle.dispose());
  assert.deepEqual(history(), before);
  for (const fixture of fixtures) {
    const { clientId, contractId, accountId } = fixture;
    assert.deepEqual(await call("settlementForContract", { clientId, contractId }, "reader"), fixture);
    assert.deepEqual(await call("settlementByAccount", { accountId }), fixture);
  }
  assert.equal(await call("settlementForContract", { clientId: "first", contractId: "legacy" }), null);
  assert.equal(await call("settlementByAccount", { accountId: "missing:01" }), null);

  const changed = { ...fixtures[1], accountId: "bbva:04" };
  assert.deepEqual(await call("setSettlement", changed), changed);
  assert.deepEqual(await call("setSettlement", changed), changed);
  assert.equal(await call("settlementByAccount", { accountId: "bbva:02" }), null);
  assert.deepEqual(await call("settlementByAccount", { accountId: "bbva:04" }), changed);
  const { items } = await call("journal", {}) as { items: Array<{ action: string; before: unknown; after: unknown }> };
  const lastChange = items.at(-1);
  assert.equal(items.filter(item => item.action === "setSettlement").length, 4);
  assert.deepEqual(lastChange?.before, { kind: "settlement", id: "services", ...fixtures[1] });
  assert.deepEqual(lastChange?.after, { kind: "settlement", id: "services", ...changed });
});

test("правка записи сохраняет связи и пишет журнал", async t => {
  const { entry, bb, database, harness, history, before } = await setup(t);
  await entry(bb);
  const call = (method: string, input: unknown, pluginId?: string) => harness.behavior.callRpc(`registry.${method}`, input,
    pluginId ? { experimental_caller: { kind: "plugin", pluginId } } : undefined);
  const business = { kind: "business", id: "self", name: "Консультант" };
  const client = { kind: "client", id: "acme", businessId: "self", name: "Acme" };
  await call("add", business);
  await call("add", { ...business, id: "other" });
  await call("add", client);
  const businessProfile = { ...business, taxId: "TEST-ID", address: "Тестовый адрес", bankName: "Тестовый банк",
    iban: "TEST-IBAN", bic: "TEST-BIC", timeZone: "Europe/Madrid" };
  const clientProfile = { ...client, legalName: "Acme Ltd", address: "Тестовый адрес", country: "DE",
    taxId: "TEST-ID", taxKind: "eu_business" };
  assert.deepEqual(await call("update", clientProfile), clientProfile);
  assert.deepEqual(await call("update", businessProfile), businessProfile);
  await assert.rejects(call("update", { ...client, businessId: "other" }), { code: "invalid" });
  await assert.rejects(call("update", { ...client, id: "missing" }), { code: "not_found" });
  await assert.rejects(call("update", client, "reader"), { code: "forbidden" });
  await assert.rejects(call("update", { ...clientProfile, country: "de" }), { code: "invalid_input" });

  database().exec(`CREATE TRIGGER reject_update_audit BEFORE INSERT ON ledger_registry_journal
    WHEN NEW.action = 'update' BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  await assert.rejects(call("update", { ...clientProfile, name: "Другое имя" }), { code: "handler_error" });
  assert.deepEqual(await call("list", { kind: "client" }), { items: [clientProfile], next: null });
  const { items } = await call("journal", { after: 3 }) as {
    items: Array<{ action: string; before: unknown; after: unknown; changedPersonal?: string[] }>;
  };
  // The journal keeps who changed what without the personal values (audit 2026-12-05 № 8): NIF, address, bank details.
  assert.deepEqual(items.map(({ action, before, after, changedPersonal }) => ({ action, before, after, changedPersonal })), [
    // A client of no type may be a person (the owner's word, 06.12.2026): its name stays out while either version is not a company.
    { action: "update", before: { ...client, name: "Скрыто" }, after: { ...client, name: "Скрыто", country: "DE", taxKind: "eu_business" },
      changedPersonal: ["legalName", "address", "taxId"] },
    // The business's name is free text: kept out of the journal; read with the current record's name.
    { action: "update", before: { ...business, name: "Скрыто" }, after: { ...business, timeZone: "Europe/Madrid" },
      changedPersonal: ["taxId", "address", "bankName", "iban", "bic"] },
  ]);
  assert.deepEqual(history(), before);
});

test("проект без Jira допустим, половина связи отклоняется", async t => {
  const { entry, bb, harness } = await setup(t);
  await entry(bb);
  const call = (method: string, input: unknown) => harness.behavior.callRpc(`registry.${method}`, input);
  const add = (input: unknown) => call("add", input);
  await add({ kind: "business", id: "self", name: "Консультант" });
  await add({ kind: "client", id: "acme", businessId: "self", name: "Acme" });
  await add({ kind: "client", id: "other", businessId: "self", name: "Другой клиент" });
  const project = { kind: "project", id: "consulting", clientId: "acme", name: "Консультации" };
  const audit = { ...project, id: "audit", name: "Аудит" };
  assert.deepEqual(await add(project), project);
  assert.deepEqual(await add(audit), audit);
  await assert.rejects(add({ ...project, id: "bad", jiraInstance: "jira" }), { code: "invalid_input" });
  await assert.rejects(call("update", { ...project, jiraProjectKey: "TEST" }), { code: "invalid_input" });
  await assert.rejects(call("update", { ...project, clientId: "other" }), { code: "invalid" });
  const linked = { ...project, jiraInstance: "jira", jiraProjectKey: "TEST" };
  assert.deepEqual(await call("update", linked), linked);
  assert.deepEqual(await call("update", { ...linked, name: "Консалтинг" }), { ...linked, name: "Консалтинг" });
  const linkedAudit = { ...audit, jiraInstance: "jira", jiraProjectKey: "TEST" };
  await assert.rejects(call("update", linkedAudit), { code: "conflict" });
  assert.deepEqual(await call("update", project), project);
  assert.deepEqual(await call("update", linkedAudit), linkedAudit);
});

test("архив импорта принадлежит одному договору", async t => {
  const { entry, bb, harness } = await setup(t);
  await entry(bb);
  const call = (method: string, input: unknown) => harness.behavior.callRpc(`registry.${method}`, input);
  const add = (input: unknown) => call("add", input);
  await add({ kind: "business", id: "self", name: "Консультант" });
  await add({ kind: "client", id: "acme", businessId: "self", name: "Acme" });
  await add({ kind: "client", id: "other", businessId: "self", name: "Другой клиент" });
  const first = { kind: "contract", id: "c1", clientId: "acme", reference: "C1", importedArchive: "mactower" };
  const second = { kind: "contract", id: "c2", clientId: "acme", reference: "C2" };
  assert.deepEqual(await add(first), first);
  const archived = { ...second, importedArchive: "mactower" };
  await assert.rejects(add(archived), { code: "conflict" });
  await add(second);
  await assert.rejects(call("update", archived), { code: "conflict" });
  await assert.rejects(call("update", { ...first, clientId: "other" }), { code: "invalid" });
  const priced = { ...first, paymentTermDays: 365, conversion: { kind: "cbr_surcharge", surcharge: "5.25", source: "Условия договора" } };
  assert.deepEqual(await call("update", priced), priced);
  await assert.rejects(call("update", { ...priced, paymentTermDays: 366 }), { code: "invalid_input" });
  await assert.rejects(call("update", { ...priced, conversion: { ...priced.conversion, surcharge: "05.25" } }),
    { code: "invalid_input" });
  for (const source of ["Д".repeat(2001), "   "]) {
    const conversion = { ...priced.conversion, source };
    await assert.rejects(add({ ...priced, id: "c3", importedArchive: undefined, conversion }), { code: "invalid_input" });
    await assert.rejects(call("update", { ...priced, conversion }), { code: "invalid_input" });
  }
  const noConversion = { ...second, paymentTermDays: 0, conversion: { kind: "none" } };
  assert.deepEqual(await call("update", noConversion), noConversion);
});

for (const form of ["плоская", "с ожидаемым телом"] as const) {
  test(`registry.update (${form}) отклоняет несовпадающий тип и сохраняет запись и журнал`, async t => {
    const { entry, bb, database, harness } = await setup(t);
    await entry(bb);
    const db = database();
    const corruptBody = '{"kind":"client","id":"broken","name":"Клиент","businessId":"office"}';
    db.prepare("INSERT INTO ledger_registry_records (kind, id, body) VALUES ('business', 'broken', ?)").run(corruptBody);
    const record = { kind: "business", id: "broken", name: "Новое название" };
    const expected = { kind: "client", id: "broken", name: "Клиент", businessId: "office" };

    await assert.rejects(harness.behavior.callRpc("registry.update", form === "плоская" ? record : { record, expected }),
      { code: "handler_error" });
    const saved = db.prepare<[], { body: string }>(
      "SELECT body FROM ledger_registry_records WHERE kind='business' AND id='broken'",
    ).get();
    assert.equal(saved?.body,
      '{"kind":"client","id":"broken","name":"Клиент","businessId":"office"}');
    assert.deepEqual(db.prepare("SELECT action FROM ledger_registry_journal").all(), []);
  });
}

test("registry.update с ожидаемым телом возвращает not_found для отсутствующей записи", async t => {
  const { entry, bb, harness } = await setup(t);
  await entry(bb);
  await assert.rejects(harness.behavior.callRpc("registry.update", {
    record: { kind: "business", id: "missing", name: "Новое название" },
    expected: { kind: "business", id: "missing", name: "Прежнее название" },
  }), { code: "not_found" });
});
