import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setup as startLedger } from "./server/fixture.ts";
import { createImporter } from "../src/adapters/bb/import.ts";

const pdf = "%PDF-1.4\n%%EOF\n";
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ledger-test-"));
  const invoices = new DatabaseSync(join(directory, "invoices.sqlite"));
  const work = new DatabaseSync(join(directory, "work.sqlite"));
  const target = new DatabaseSync(":memory:");
  t.after(() => {
    invoices.close();
    work.close();
    target.close();
    rmSync(directory, { recursive: true, force: true });
  });
  invoices.exec("CREATE TABLE invoices(year INTEGER, number INTEGER, record BLOB, PRIMARY KEY(year, number))");
  const invoice = {
    connectionID: "test-connection", createdAt: 815443200,
    draft: {number: "5", date: 815443200, month: "2026-10", currency: "EUR", amount: "7175,00"},
    seller: {}, payer: {}, pdf: Buffer.from(pdf).toString("base64"),
  };
  const writeInvoice = (value = invoice) =>
    invoices.prepare("INSERT OR REPLACE INTO invoices VALUES (2026, 5, ?)").run(encode(value));
  writeInvoice();
  work.exec(`
    CREATE TABLE worklogs(connection_id TEXT, remote_id TEXT, issue_id TEXT, issue_key TEXT,
      space_id TEXT, work_day TEXT, seconds INTEGER, updated_at REAL, deleted INTEGER,
      PRIMARY KEY(connection_id, remote_id));
    CREATE TABLE worklog_tombstones(connection_id TEXT, remote_id TEXT, deleted_at REAL,
      PRIMARY KEY(connection_id, remote_id));
    CREATE TABLE worklog_starts(connection_id TEXT, remote_id TEXT, started_at REAL,
      PRIMARY KEY(connection_id, remote_id));
    INSERT INTO worklogs VALUES ('test-connection','1','10','TEST-10','p','2026-10-10',3600,100,0);
    INSERT INTO worklogs VALUES ('test-connection','2','10','TEST-10','p','2026-10-10',7200,100,0);
    INSERT INTO worklog_tombstones VALUES ('test-connection','2',100);
    INSERT INTO worklog_tombstones VALUES ('test-connection','3',80);
    INSERT INTO worklog_starts VALUES ('test-connection','1',95);
  `);
  const map = (connections: Record<string, string>) => writeFileSync(join(directory, "mapping.json"),
    JSON.stringify({ archive: "test-archive", connections }));
  map({"test-connection": "test-jira"});
  return {directory, target, invoice, writeInvoice, work, map};
}

test("предпросмотр сверяет часы, исходную сумму и оригинал, применение и повтор атомарны", (t) => {
  const { directory, target } = setup(t);
  const importer = createImporter(target, directory);
  const sources = ["invoices.sqlite", "work.sqlite", "mapping.json"];
  const before = sources.map(file => readFileSync(join(directory, file)));
  const preview = importer.preview();
  assert.deepEqual(preview.counts, { insert: 4, update: 0, same: 0, stale: 0, conflict: 0 });
  assert.deepEqual(preview.invoices, [{ period: "2026-10", currency: "EUR", count: 1, minor: "717500" }]);
  assert.deepEqual(preview.worklogs, [{ period: "2026-10", connection: "test-connection", count: 1, seconds: "3600" }]);
  assert.deepEqual(preview.matched, { invoices: preview.invoices, worklogs: preview.worklogs });
  assert.deepEqual(importer.journal(), []);
  assert.deepEqual(importer.apply(preview.token), preview);
  assert.deepEqual(importer.apply(preview.token), preview);
  assert.equal(importer.journal().length, 1);
  assert.equal(importer.preview().counts.same, 4);
  assert.deepEqual(sources.map(file => readFileSync(join(directory, file))), before);
  const archive = target.prepare("SELECT pdf, pdf_hash, record FROM imported_invoices").get()!;
  assert.equal(Buffer.from(archive.pdf as Uint8Array).toString(), pdf);
  assert.equal(archive.pdf_hash, "14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad");
  assert.equal(JSON.parse(Buffer.from(archive.record as Uint8Array).toString()).draft.amount, "7175,00");
  const rows = target.prepare("SELECT instance, remote_id, updated_at, deleted, started_at FROM imported_worklogs ORDER BY remote_id").all();
  assert.deepEqual(rows.map(row => Object.values(row)), [
    ["test-jira", "1", 100, 0, 95], ["test-jira", "2", 100, 1, null], ["test-jira", "3", 80, 1, null],
  ]);
});

test("изменение снимка аннулирует предпросмотр, коллизия выставленного счёта блокирует партию", (t) => {
  const { directory, target, invoice, writeInvoice } = setup(t);
  const importer = createImporter(target, directory);
  const first = importer.preview();
  writeInvoice({...invoice, draft: {...invoice.draft, amount: "10"}});
  assert.throws(() => importer.apply(first.token), /устарел/);
  assert.deepEqual(importer.journal(), []);
  importer.apply(importer.preview().token);
  writeInvoice(invoice);
  const conflict = importer.preview();
  assert.equal(conflict.counts.conflict, 1);
  assert.throws(() => importer.apply(conflict.token), /конфликт/);
  assert.equal(importer.journal().length, 1);
});

test("старый worklog не воскрешает удаление, более новая версия применяется", (t) => {
  const { directory, target, work } = setup(t);
  const importer = createImporter(target, directory);
  importer.apply(importer.preview().token);
  work.exec("DELETE FROM worklog_tombstones");
  const stale = importer.preview();
  assert.equal(stale.counts.stale, 1);
  assert.equal(stale.worklogs[0].seconds, "10800");
  assert.equal(stale.matched.worklogs[0].seconds, "3600");
  work.exec("UPDATE worklogs SET updated_at=101 WHERE remote_id='2'");
  const updated = importer.preview();
  assert.equal(updated.counts.update, 1);
  importer.apply(updated.token);
  assert.equal(target.prepare("SELECT deleted FROM imported_worklogs WHERE remote_id='2'").get()?.deleted, 0);
});

test("отклоняет несопоставленное подключение и недостоверный PDF без вывода исходных данных", (t) => {
  const { directory, target, map, invoice, writeInvoice } = setup(t);
  const importer = createImporter(target, directory);
  map({});
  assert.throws(() => importer.preview(), /сопоставление/);
  map({"test-connection": "test-jira"});
  writeInvoice({...invoice, pdf: "invalid!"});
  assert.throws(() => importer.preview(), /снимок счетов/);
  assert.deepEqual(importer.journal(), []);
});

test("смена привязки после импорта не дублирует списания", (t) => {
  const { directory, target, map } = setup(t);
  const importer = createImporter(target, directory);
  importer.apply(importer.preview().token);
  map({"test-connection": "another-instance"});
  assert.throws(() => importer.preview(), /сопоставление.*изменилось/);
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM imported_worklogs").get()?.count, 3);
});

test("ошибка записи worklog откатывает счета и журнал", (t) => {
  const { directory, target } = setup(t);
  const importer = createImporter(target, directory);
  const preview = importer.preview();
  target.exec("CREATE TRIGGER fail_write BEFORE INSERT ON imported_worklogs BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  assert.throws(() => importer.apply(preview.token), /synthetic write failure/);
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM imported_invoices").get()?.count, 0);
  assert.deepEqual(importer.journal(), []);
});

test("сессия владельца через SDK BB разрешает предпросмотр, подтверждение и журнал импорта", async (t) => {
  const { mkdirSync, renameSync } = await import("node:fs");
  const { directory } = setup(t);
  const pluginDir = join(directory, "plugins", "makosh-ledger");
  mkdirSync(join(pluginDir, "mactower-import"), { recursive: true });
  for (const file of ["invoices.sqlite", "work.sqlite", "mapping.json"]) {
    renameSync(join(directory, file), join(pluginDir, "mactower-import", file));
  }
  const { harness, rpc, unlock } = await startLedger(t, directory);
  await assert.rejects(harness.behavior.runCli(["preview"]), /registers no CLI command/);
  await assert.rejects(rpc("import.preview", {}), { code: "forbidden" });
  const token = await unlock();
  const preview = await rpc("import.preview", { token }) as { token: string; counts: { insert: number } };
  assert.equal(preview.counts.insert, 4);
  assert.deepEqual(await rpc("import.journal", { token }), []);
  await assert.rejects(rpc("import.apply", { confirmation: preview.token }), { code: "forbidden" });
  const result = await rpc("import.apply", { token, confirmation: preview.token }) as { token: string };
  assert.equal(result.token, preview.token);
  const journal = await rpc("import.journal", { token }) as { counts: { insert: number } }[];
  assert.equal(journal[0].counts.insert, 4);
});

test("подключения одного экземпляра сходятся в одну запись Jira, другой экземпляр сохраняется отдельно", (t) => {
  const { directory, target, work, map } = setup(t);
  work.exec(`
    INSERT INTO worklogs VALUES ('alias','1','10','TEST-10','p','2026-10-10',3600,100,0);
    INSERT INTO worklog_starts VALUES ('alias','1',95);
    INSERT INTO worklogs VALUES ('other','1','10','TEST-10','p','2026-10-10',1800,100,0);
  `);
  map({"test-connection": "test-jira", alias: "test-jira", other: "other-jira"});
  const importer = createImporter(target, directory);
  const preview = importer.preview();
  assert.deepEqual(preview.counts, { insert: 5, update: 0, same: 1, stale: 0, conflict: 0 });
  importer.apply(preview.token);
  const rows = target.prepare("SELECT instance, seconds FROM imported_worklogs WHERE remote_id='1' ORDER BY instance").all();
  assert.deepEqual(rows.map(row => Object.values(row)), [["other-jira", 1800], ["test-jira", 3600]]);
});

test("устаревший формат SQLite без таблиц начала и tombstones сохраняет длительность", (t) => {
  const { directory, target, work } = setup(t);
  work.exec("DROP TABLE worklog_starts; DROP TABLE worklog_tombstones");
  const importer = createImporter(target, directory);
  const preview = importer.preview();
  assert.deepEqual(preview.worklogs, [{ period: "2026-10", connection: "test-connection", count: 2, seconds: "10800" }]);
  importer.apply(preview.token);
  assert.equal(target.prepare("SELECT started_at FROM imported_worklogs WHERE remote_id='1'").get()?.started_at, null);
});

test("при наличии WAL результат не читается из потенциально неполной копии", (t) => {
  const { directory, target, work } = setup(t);
  work.exec("PRAGMA journal_mode=WAL; UPDATE worklogs SET seconds=5000");
  assert.throws(() => createImporter(target, directory).preview(), /автономная копия SQLite/);
});

test("импорт MacTower через import.preview/apply проводит перенесённый счёт в регистр взаиморасчётов договора архива", async (t) => {
  const { mkdirSync, renameSync } = await import("node:fs");
  const { directory } = setup(t);
  const pluginDir = join(directory, "plugins", "makosh-ledger");
  mkdirSync(join(pluginDir, "mactower-import"), { recursive: true });
  for (const file of ["invoices.sqlite", "work.sqlite", "mapping.json"]) {
    renameSync(join(directory, file), join(pluginDir, "mactower-import", file));
  }
  const { rpc, unlock } = await startLedger(t, directory);
  const token = await unlock();
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: "test-archive" },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bank" });
  assert.deepEqual(await rpc("settlements.balances", { token }), []);
  const preview = await rpc("import.preview", { token }) as { token: string };
  await rpc("import.apply", { token, confirmation: preview.token });
  // MacTower № 5 of 10.2026, 7 175,00 €, dated the period's last day.
  assert.deepEqual(await rpc("settlements.balances", { token }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "717500", advanceMinor: "0" }]);
  const { moves } = await rpc("settlements.moves", { token, clientId: "client" }) as { moves: { date: string; invoiceId: string }[] };
  assert.deepEqual(moves.map(row => [row.date, row.invoiceId]), [["2026-10-31", "imported:test-archive:2026:5"]]);
  assert.equal((await rpc("settlements.check", { token }) as { ok: boolean }).ok, true);
});

test("импорт MacTower поверх выпущенного в Ledger счёта с тем же номером и годом: конфликт виден в сверке, долг не удваивается", async (t) => {
  const { mkdirSync, renameSync } = await import("node:fs");
  const { randomUUID } = await import("node:crypto");
  const { directory } = setup(t);
  const pluginDir = join(directory, "plugins", "makosh-ledger");
  mkdirSync(join(pluginDir, "mactower-import"), { recursive: true });
  for (const file of ["invoices.sqlite", "work.sqlite", "mapping.json"]) {
    renameSync(join(directory, file), join(pluginDir, "mactower-import", file));
  }
  const { rpc, unlock } = await startLedger(t, directory);
  const token = await unlock();
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "US", taxId: "98-7654321", taxKind: "non_eu_business",
      address: "1 Main Street, Springfield" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: "test-archive" },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("registry.setSettlement", { token, clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: "bank" });
  // № 5 of 2026 issued in Ledger first, for the same 7 175,00 €: the series continues after № 4 used before Ledger.
  const series = { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 4 } };
  const { token: seriesToken } = await rpc("invoices.previewSeries", { token, ...series }) as { token: string };
  await rpc("invoices.setSeries", { token, ...series, confirmation: seriesToken });
  const draft = await rpc("invoices.createDraft", { token, requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", 
    issuedOn: "2026-11-02", period: null, currency: "EUR", note: "", lines: [{ description: "Работы", minor: "717500", vat: "client" }] } }) as { id: string };
  const id = draft.id.slice("manual:".length);
  const { token: confirmation } = await rpc("invoices.previewIssue", { token, id }) as { token: string };
  await rpc("invoices.issue", { token, id, confirmation });
  const preview = await rpc("import.preview", { token }) as { token: string };
  await rpc("import.apply", { token, confirmation: preview.token });
  assert.deepEqual(await rpc("settlements.balances", { token }),
    [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "717500", advanceMinor: "0" }]);
  const check = await rpc("settlements.check", { token }) as { ok: boolean; duplicates: string[] };
  assert.deepEqual([check.ok, check.duplicates], [true, ["imported:test-archive:2026:5"]]);
  // The carried-over copy is reversed on the later of the two dates and names the Ledger invoice.
  const { moves } = await rpc("settlements.moves", { token, clientId: "client" }) as { moves: { date: string; kind: string; invoiceId: string; minor: string }[] };
  assert.deepEqual(moves.map(row => [row.date, row.kind, row.invoiceId, row.minor]), [
    ["2026-10-31", "invoice", "imported:test-archive:2026:5", "717500"],
    ["2026-11-02", "invoice", draft.id, "717500"],
    ["2026-11-02", "void", "imported:test-archive:2026:5", "-717500"],
  ]);
});
