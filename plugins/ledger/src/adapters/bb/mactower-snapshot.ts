import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Invoice, Snapshot, Worklog } from "../../core/import-plan.ts";

export class ImportError extends Error {}

export function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

const id = z.string().min(1).max(512);
const operatorId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const mappingSchema = z.strictObject({ archive: operatorId, connections: z.record(id, operatorId) });
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const invoiceSchema = z.object({
  connectionID: id,
  createdAt: z.number(),
  draft: z.object({
    number: z.string(),
    date: z.number(),
    month,
    currency: z.enum(["EUR", "RUB", "USD", "GBP", "CHF"]),
    amount: z.string().trim().regex(/^\d{1,12}(?:[.,]\d{1,2})?$/),
  }),
  seller: z.record(z.string(), z.unknown()),
  payer: z.record(z.string(), z.unknown()),
  pdf: z.base64(),
});
const invoiceRow = z.object({
  year: z.int().min(2000).max(9999), number: z.int().min(1).max(999999),
  record: z.instanceof(Uint8Array),
});
const worklogRow = z.object({
  connection_id: id, remote_id: id, updated_at: z.number(),
  issue_id: id, issue_key: id, space_id: id,
  work_day: z.iso.date(), seconds: z.int().nonnegative(),
  deleted: z.union([z.literal(0), z.literal(1)]), started_at: z.number().nullable(),
});
const tombstoneRow = z.object({ connection_id: id, remote_id: id, deleted_at: z.number() });

function readSnapshot<T>(file: string, label: string, read: (db: DatabaseSync) => T): T {
  try {
    if (!lstatSync(file).isFile() || ["-wal", "-shm", "-journal"].some(suffix => existsSync(file + suffix))) {
      throw new Error();
    }
    const url = pathToFileURL(file);
    url.searchParams.set("immutable", "1");
    const db = new DatabaseSync(url, { readOnly: true });
    try {
      db.exec("PRAGMA trusted_schema = OFF");
      return read(db);
    } finally {
      db.close();
    }
  } catch {
    // SQLite and schema errors may contain local paths or private values.
    throw new ImportError(`Не удалось прочитать снимок ${label}. Нужна автономная копия SQLite без файлов WAL или журнала.`);
  }
}

function readInvoices(db: DatabaseSync, archive: string): Invoice[] {
  return db.prepare("SELECT year, number, record FROM invoices ORDER BY year, number").all().map(row => {
    const { year, number, record } = invoiceRow.parse(row);
    const saved = invoiceSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(record)));
    const [whole, fraction = ""] = saved.draft.amount.replace(",", ".").split(".");
    const minor = BigInt(whole + fraction.padEnd(2, "0"));
    const pdf = Buffer.from(saved.pdf, "base64");
    if (saved.draft.number !== String(number) || minor <= 0n || pdf.subarray(0, 5).toString() !== "%PDF-") {
      throw new Error();
    }
    return {
      archive, year, number, period: saved.draft.month, currency: saved.draft.currency,
      minor: minor.toString(), record, recordHash: sha256(record), pdf, pdfHash: sha256(pdf),
    };
  });
}

function hasTable(db: DatabaseSync, name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'").get(name));
}

function readWorklogs(db: DatabaseSync): Omit<Worklog, "instance">[] {
  if (!hasTable(db, "worklogs")) throw new Error();
  const starts = hasTable(db, "worklog_starts");
  const rows = db.prepare(`
    SELECT w.connection_id, w.remote_id, w.issue_id, w.issue_key, w.space_id,
           w.work_day, w.seconds, w.updated_at, w.deleted, ${starts ? "s.started_at" : "NULL"} AS started_at
    FROM worklogs w
    ${starts ? "LEFT JOIN worklog_starts s USING (connection_id, remote_id)" : ""}
    ORDER BY w.connection_id, w.remote_id
  `).all();
  const versions = new Map<string, Omit<Worklog, "instance">>();
  for (const raw of rows) {
    const row = worklogRow.parse(raw);
    versions.set(JSON.stringify([row.connection_id, row.remote_id]), {
      connection: row.connection_id, remoteId: row.remote_id, updatedAt: row.updated_at,
      details: row.deleted ? null : {
        issueId: row.issue_id, issueKey: row.issue_key, space: row.space_id,
        day: row.work_day, seconds: row.seconds, startedAt: row.started_at,
      },
    });
  }
  if (hasTable(db, "worklog_tombstones")) {
    for (const raw of db.prepare("SELECT connection_id, remote_id, deleted_at FROM worklog_tombstones ORDER BY connection_id, remote_id").all()) {
      const row = tombstoneRow.parse(raw);
      const key = JSON.stringify([row.connection_id, row.remote_id]);
      const previous = versions.get(key);
      if (!previous || previous.updatedAt <= row.deleted_at) {
        versions.set(key, { connection: row.connection_id, remoteId: row.remote_id, updatedAt: row.deleted_at, details: null });
      }
    }
  }
  return [...versions.values()];
}

export type MacTowerMapping = z.infer<typeof mappingSchema>;

function readMapping(directory: string): MacTowerMapping {
  try {
    const file = join(directory, "mapping.json");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error();
    return mappingSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    throw new ImportError("Не удалось прочитать сопоставление подключений MacTower с экземплярами Jira.");
  }
}

export function importSource(directory: string, archive: string) {
  const workPath = join(directory, "work.sqlite");
  const invoicePath = join(directory, "invoices.sqlite");
  if (!existsSync(workPath) && !existsSync(invoicePath)) return null;
  const defaults = existsSync(join(directory, "mapping.json")) ? readMapping(directory) : { archive, connections: {} };
  const worklogs = readSnapshot(workPath, "списаний", readWorklogs);
  const connections = [...new Set(worklogs.map(row => row.connection))].sort();
  const mapping = { archive: defaults.archive, connections: Object.fromEntries(connections
    .filter(key => Object.hasOwn(defaults.connections, key)).map(key => [key, defaults.connections[key]])) };
  const invoices = readSnapshot(invoicePath, "счетов", db => readInvoices(db, mapping.archive));
  return {
    source: { id: "mactower", label: "Подготовленные снимки MacTower", connections },
    mapping,
    revision: sha256(JSON.stringify([mapping, worklogs, invoices.map(invoice => invoice.recordHash)])),
  };
}

export function loadMacTowerSnapshot(directory: string, mapping = readMapping(directory)): Snapshot {
  const invoices = readSnapshot(join(directory, "invoices.sqlite"), "счетов", db => readInvoices(db, mapping.archive));
  const sourceWorklogs = readSnapshot(join(directory, "work.sqlite"), "списаний", readWorklogs);
  const worklogs = sourceWorklogs.map(worklog => {
    if (!Object.hasOwn(mapping.connections, worklog.connection)) {
      throw new ImportError("Для одного или нескольких подключений MacTower отсутствует сопоставление с экземпляром Jira.");
    }
    return { ...worklog, instance: mapping.connections[worklog.connection] };
  });
  return { archive: mapping.archive, invoices, worklogs };
}
