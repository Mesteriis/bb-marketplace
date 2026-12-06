import { invoiceAction, summarize, worklogAction } from "../../core/import-plan.ts";
import type { Action, Invoice, Worklog } from "../../core/import-plan.ts";
import { fixMissingParties } from "./invoices/parties.ts";
import { ledgerDay } from "../../core/settlements/ledger-day.ts";
import { ImportError, type MacTowerMapping, loadMacTowerSnapshot, sha256 } from "./mactower-snapshot.ts";

type Binding = string | number | null | Uint8Array;
type Row = Record<string, unknown>;
export type ImportDatabase = {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...values: Binding[]): Row | undefined;
    all(...values: Binding[]): Row[];
    run(...values: Binding[]): unknown;
  };
};

export class StaleImport extends ImportError {}

function mappingFingerprint(mapping: MacTowerMapping | undefined) {
  return mapping && sha256(JSON.stringify([mapping.archive, Object.entries(mapping.connections).sort()]));
}

export function createImporter(db: ImportDatabase, directory: string) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS imported_invoices (
      archive TEXT NOT NULL, year INTEGER NOT NULL, number INTEGER NOT NULL,
      period TEXT NOT NULL, currency TEXT NOT NULL, minor TEXT NOT NULL,
      record BLOB NOT NULL, record_hash TEXT NOT NULL, pdf BLOB NOT NULL, pdf_hash TEXT NOT NULL,
      PRIMARY KEY (archive, year, number)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS imported_worklogs (
      instance TEXT NOT NULL, remote_id TEXT NOT NULL, source_connection TEXT NOT NULL,
      updated_at REAL NOT NULL, deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),
      issue_id TEXT, issue_key TEXT, space TEXT, day TEXT, seconds INTEGER, started_at REAL,
      PRIMARY KEY (instance, remote_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mactower_connections (
      archive TEXT NOT NULL, connection TEXT NOT NULL, instance TEXT NOT NULL,
      PRIMARY KEY (archive, connection)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mactower_import_runs (
      token TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL, summary TEXT NOT NULL
    ) STRICT;
  `);

  const findInvoice = db.prepare("SELECT record_hash, pdf_hash FROM imported_invoices WHERE archive=? AND year=? AND number=?");
  const verifyInvoice = db.prepare("SELECT pdf, record FROM imported_invoices WHERE archive=? AND year=? AND number=?");
  const insertInvoice = db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const findWorklog = db.prepare("SELECT * FROM imported_worklogs WHERE instance=? AND remote_id=?");
  const writeWorklog = db.prepare(`
    INSERT INTO imported_worklogs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(instance, remote_id) DO UPDATE SET
      source_connection=excluded.source_connection, updated_at=excluded.updated_at, deleted=excluded.deleted,
      issue_id=excluded.issue_id, issue_key=excluded.issue_key, space=excluded.space,
      day=excluded.day, seconds=excluded.seconds, started_at=excluded.started_at
  `);
  const findConnection = db.prepare("SELECT instance FROM mactower_connections WHERE archive=? AND connection=?");
  const saveConnection = db.prepare("INSERT INTO mactower_connections VALUES (?, ?, ?)");
  const findReceipt = db.prepare("SELECT summary FROM mactower_import_runs WHERE token=?");
  const saveReceipt = db.prepare("INSERT INTO mactower_import_runs VALUES (?, ?, ?)");

  function storedWorklog(row: Row, { instance, remoteId }: Worklog): Worklog {
    return {
      instance, remoteId, connection: row.source_connection as string, updatedAt: row.updated_at as number,
      details: row.deleted ? null : {
        issueId: row.issue_id as string, issueKey: row.issue_key as string, space: row.space as string,
        day: row.day as string, seconds: row.seconds as number, startedAt: row.started_at as number | null,
      },
    };
  }

  function plan(mapping?: MacTowerMapping) {
    const snapshot = loadMacTowerSnapshot(directory, mapping);
    const counts: Record<Action, number> = { insert: 0, update: 0, same: 0, stale: 0, conflict: 0 };
    const differences: Array<{ key: (string | number)[]; action: "stale" | "conflict" }> = [];
    const digest: unknown[] = ["mactower-import-v1", snapshot.archive];
    if (mapping) digest.push(mappingFingerprint(mapping));
    const newInvoices: Invoice[] = [];
    const matchingInvoices: Invoice[] = [];
    const changedWorklogs: Worklog[] = [];
    const connectionBindings = new Map<string, string>();
    const usedConnections = new Set<string>();
    const projectedWorklogs = new Map<string, Worklog | undefined>();

    function count(action: Action, key: (string | number)[]) {
      counts[action]++;
      if (action === "stale" || action === "conflict") differences.push({ key, action });
    }

    for (const invoice of snapshot.invoices) {
      const key = [invoice.archive, invoice.year, invoice.number] as const;
      const current = findInvoice.get(...key);
      const action = current && current.pdf_hash !== invoice.pdfHash
        ? "conflict" : invoiceAction(invoice, current?.record_hash as string | undefined);
      count(action, ["invoice", ...key]);
      digest.push([key, invoice.recordHash, current, action]);
      if (action === "insert") newInvoices.push(invoice);
      if (action !== "conflict") matchingInvoices.push(invoice);
    }

    // Older versions get compared to the newest version first, including across mapped connections.
    snapshot.worklogs.sort((a, b) => b.updatedAt - a.updatedAt || Number(a.details !== null) - Number(b.details !== null));
    for (const worklog of snapshot.worklogs) {
      if (!usedConnections.has(worklog.connection)) {
        const saved = findConnection.get(snapshot.archive, worklog.connection);
        if (saved && saved.instance !== worklog.instance) {
          throw new ImportError("Сохранённое сопоставление подключения изменилось. Нужна ручная сверка.");
        }
        if (!saved) connectionBindings.set(worklog.connection, worklog.instance);
        usedConnections.add(worklog.connection);
      }
      const key = [worklog.instance, worklog.remoteId] as const;
      const mapKey = JSON.stringify(key);
      if (!projectedWorklogs.has(mapKey)) {
        const row = findWorklog.get(...key);
        projectedWorklogs.set(mapKey, row && storedWorklog(row, worklog));
      }
      const current = projectedWorklogs.get(mapKey);
      const action = worklogAction(worklog, current);
      count(action, ["worklog", ...key]);
      digest.push([worklog, current, action]);
      if (action === "insert" || action === "update") {
        changedWorklogs.push(worklog);
        projectedWorklogs.set(mapKey, worklog);
      }
    }

    const matchingWorklogs = snapshot.worklogs.filter(worklog => worklogAction(
      worklog, projectedWorklogs.get(JSON.stringify([worklog.instance, worklog.remoteId])),
    ) === "same");
    const token = sha256(JSON.stringify(digest));
    return {
      archive: snapshot.archive,
      connectionBindings,
      newInvoices,
      changedWorklogs,
      matchingInvoices,
      matchingWorklogs,
      summary: {
        token, counts, ...summarize(snapshot),
        matched: summarize({ archive: snapshot.archive, invoices: matchingInvoices, worklogs: matchingWorklogs }),
        differences: differences.slice(0, 100),
      },
    };
  }

  type Summary = ReturnType<typeof plan>["summary"];

  function inTransaction<T>(mode: "BEGIN" | "BEGIN IMMEDIATE", run: () => T): T {
    db.exec(mode);
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return {
    preview: (mapping?: MacTowerMapping) => inTransaction("BEGIN", () => plan(mapping).summary),
    apply: (token: string, mapping?: MacTowerMapping) => inTransaction("BEGIN IMMEDIATE", () => {
      const receipt = findReceipt.get(token);
      const fingerprint = mappingFingerprint(mapping);
      if (receipt) {
        const { appliedMapping, ...summary } = JSON.parse(receipt.summary as string) as Summary & { appliedMapping?: string };
        if (appliedMapping !== fingerprint) throw new StaleImport("Сопоставление предпросмотра изменилось.");
        return summary;
      }
      const { archive, connectionBindings, summary, newInvoices, changedWorklogs, matchingInvoices, matchingWorklogs } = plan(mapping);
      if (summary.token !== token) throw new StaleImport("Предпросмотр устарел. Создайте новый предпросмотр.");
      if (summary.counts.conflict) throw new ImportError("В партии есть конфликт. Импорт приостановлен.");
      for (const item of newInvoices) {
        insertInvoice.run(item.archive, item.year, item.number, item.period, item.currency, item.minor,
          item.record, item.recordHash, item.pdf, item.pdfHash);
      }
      for (const { instance, remoteId, connection, updatedAt, details } of changedWorklogs) {
        writeWorklog.run(instance, remoteId, connection, updatedAt, details ? 0 : 1,
          details?.issueId ?? null, details?.issueKey ?? null, details?.space ?? null,
          details?.day ?? null, details?.seconds ?? null, details?.startedAt ?? null);
      }
      for (const [connection, instance] of connectionBindings) {
        saveConnection.run(archive, connection, instance);
      }
      for (const invoice of matchingInvoices) {
        const stored = verifyInvoice.get(invoice.archive, invoice.year, invoice.number);
        if (!(stored?.pdf instanceof Uint8Array) || !(stored.record instanceof Uint8Array)
          || sha256(stored.pdf) !== invoice.pdfHash || sha256(stored.record) !== invoice.recordHash) {
          throw new ImportError("Контрольная сумма сохранённого счёта не совпала. Партия отменена.");
        }
      }
      for (const worklog of matchingWorklogs) {
        const row = findWorklog.get(worklog.instance, worklog.remoteId);
        if (!row || worklogAction(worklog, storedWorklog(row, worklog)) !== "same") {
          throw new ImportError("Сохранённые списания не прошли сверку. Партия отменена.");
        }
      }
      // Carried-over invoices of a contract's archive keep the client's parties as of the import (review of the K1 audit, 2).
      fixMissingParties(db, ledgerDay(), "import");
      saveReceipt.run(token, new Date().toISOString(), JSON.stringify({ ...summary, appliedMapping: fingerprint }));
      return summary;
    }),
    journal: () => db.prepare("SELECT token, applied_at, summary FROM mactower_import_runs ORDER BY applied_at DESC, rowid DESC LIMIT 20")
      .all().map(row => {
        const { counts } = JSON.parse(row.summary as string) as Summary;
        return { token: row.token as string, appliedAt: row.applied_at as string, counts };
      }),
  };
}
