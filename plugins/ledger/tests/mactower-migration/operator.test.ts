import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";

const operator = fileURLToPath(new URL("../../tools/mactower-migration/run.ts", import.meta.url));
const counts = (insert: number, same: number) => ({ insert, update: 0, same, stale: 0, conflict: 0 });
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ledger-test-migration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  mkdirSync(source);
  const target = join(root, "ledger.sqlite");
  const output = join(root, "ready.sqlite");
  const mapping = join(source, "mapping.json");
  writeFileSync(mapping, '{"archive":"synthetic","connections":{"old":"jira-test"}}');
  const invoices = new DatabaseSync(join(source, "invoices.sqlite"));
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
  const record = Buffer.from(JSON.stringify({
    connectionID: "old", createdAt: 0, seller: {}, payer: {}, pdf: pdf.toString("base64"),
    draft: { number: "5", date: 0, month: "2026-10", currency: "EUR", amount: "12,34" },
  }));
  invoices.exec("CREATE TABLE invoices(year INTEGER, number INTEGER, record BLOB)");
  invoices.prepare("INSERT INTO invoices VALUES (2026, 5, ?)").run(record);
  invoices.close();
  const work = new DatabaseSync(join(source, "work.sqlite"));
  work.exec(`
    CREATE TABLE worklogs(connection_id TEXT, remote_id TEXT, issue_id TEXT, issue_key TEXT,
      space_id TEXT, work_day TEXT, seconds INTEGER, updated_at REAL, deleted INTEGER);
    INSERT INTO worklogs VALUES ('old','1','10','TEST-10','p','2026-10-10',3600,100,0);
  `);
  work.close();
  const ledger = new DatabaseSync(target);
  migrateRegistry(ledger);
  createImporter(ledger, source);
  ledger.close();

  const run = (...args: string[]) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", operator, ...args],
    { encoding: "utf8" });
  const result = (...args: string[]) => {
    const child = run(...args);
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const reject = (message: RegExp, ...args: string[]) => {
    const child = run(...args);
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, message);
    assert.equal(child.stdout, "");
  };
  return { source, target, output, mapping, pdf, record, reject, result };
}

test("оператор сверяет сопоставление, количество и оригиналы, повтор не добавляет строк", t => {
  const { source, target, output, pdf, record, result } = fixture(t);
  const inputs = [target, ...["mapping.json", "invoices.sqlite", "work.sqlite"].map(name => join(source, name))];
  const before = inputs.map(file => hash(readFileSync(file)));
  const preview = result("preview", source, target);
  assert.deepEqual(preview.summary.counts, counts(2, 0));
  assert.deepEqual(preview.summary.matched, {
    invoices: [{ period: "2026-10", currency: "EUR", count: 1, minor: "1234" }],
    worklogs: [{ period: "2026-10", connection: "old", count: 1, seconds: "3600" }],
  });
  assert.equal(existsSync(output), false);
  const applied = result("apply", source, target, preview.confirmation, output);
  assert.deepEqual(applied.totals, { invoices: 1, worklogs: 1 });
  assert.equal(applied.verifiedOriginals, 1);
  assert.deepEqual(applied.repeat.counts, counts(0, 2));
  const db = new DatabaseSync(output, { readOnly: true });
  const invoice = db.prepare("SELECT pdf, record FROM imported_invoices").get()!;
  assert.equal(hash(invoice.pdf as Uint8Array), "14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad");
  assert.deepEqual(Buffer.from(invoice.pdf as Uint8Array), pdf);
  assert.deepEqual(Buffer.from(invoice.record as Uint8Array), record);
  assert.equal(db.prepare("SELECT instance FROM imported_worklogs").get()?.instance, "jira-test");
  db.close();
  const repeat = result("preview", source, output);
  assert.deepEqual(repeat.summary.counts, counts(0, 2));
  assert.deepEqual(result("apply", source, output, repeat.confirmation, output + ".repeat").totals, applied.totals);
  assert.deepEqual(inputs.map(file => hash(readFileSync(file))), before);
});

test("подтверждение устаревает при изменении байтов сопоставления или исходной БД Ledger", t => {
  const { source, target, output, mapping, reject, result } = fixture(t);
  const preview = result("preview", source, target);
  const originalMapping = readFileSync(mapping, "utf8");
  writeFileSync(mapping, originalMapping + "\n");
  reject(/Подтверждение устарело/, "apply", source, target, preview.confirmation, output);
  assert.equal(existsSync(output), false);
  writeFileSync(mapping, originalMapping);
  const db = new DatabaseSync(target);
  db.exec("PRAGMA user_version=1");
  db.close();
  reject(/Подтверждение устарело/, "apply", source, target, preview.confirmation, output);
  assert.equal(existsSync(output), false);
});

test("оператор отказывается публиковать конфликт, SQLite с WAL и занятый выходной путь", t => {
  const { source, target, output, reject, result } = fixture(t);
  const preview = result("preview", source, target);
  writeFileSync(output, "existing");
  reject(/уже существует/, "apply", source, target, preview.confirmation, output);
  assert.equal(readFileSync(output, "utf8"), "existing");
  const wal = join(source, "work.sqlite-wal");
  writeFileSync(wal, "");
  reject(/без WAL/, "preview", source, target);
  rmSync(wal);
  result("apply", source, target, preview.confirmation, output + ".first");
  const db = new DatabaseSync(output + ".first");
  db.exec("UPDATE imported_invoices SET pdf_hash='different'");
  db.close();
  const conflict = result("preview", source, output + ".first");
  assert.equal(conflict.summary.counts.conflict, 1);
  reject(/есть конфликт/, "apply", source, output + ".first", conflict.confirmation, output + ".conflict");
  assert.equal(existsSync(output + ".conflict"), false);
});
