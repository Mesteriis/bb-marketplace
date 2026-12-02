import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";

export function prepareSnapshot(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ledger-operations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "plugins", "makosh-ledger", "mactower-import");
  mkdirSync(directory, { recursive: true });
  const invoices = new DatabaseSync(join(directory, "invoices.sqlite"));
  invoices.exec("CREATE TABLE invoices(year INTEGER, number INTEGER, record BLOB)");
  invoices.close();
  const work = new DatabaseSync(join(directory, "work.sqlite"));
  work.exec(`CREATE TABLE worklogs(connection_id TEXT, remote_id TEXT, issue_id TEXT, issue_key TEXT,
    space_id TEXT, work_day TEXT, seconds INTEGER, updated_at REAL, deleted INTEGER);
    INSERT INTO worklogs VALUES ('source','1','10','TEST-10','p','2026-10-10',3600,100,0)`);
  t.after(() => work.close());
  return { root, work };
}
