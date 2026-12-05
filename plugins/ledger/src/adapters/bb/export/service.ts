import { randomUUID } from "node:crypto";
import { archivedQuarter, archiveRecord } from "../../../core/tax-archive/model.ts";
import { id as recordId, type Actor } from "../../../core/registry/model.ts";
import {
  quarterRequest, quarterScope, quarterVersion, type QuarterRequest, type QuarterScope, type QuarterVersion,
} from "../../../core/export/model.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import { buildQuarterPackage } from "./package.ts";
import { quarterBilling, quarterSnapshot, type QuarterSources } from "./sources.ts";

function requireOwner(actor: Actor | null): Actor {
  if (actor?.role !== "owner" || !recordId.safeParse(actor.id).success) {
    throw new Error("Недостаточно прав для доступа к квартальному пакету.");
  }
  return actor;
}

function metadata(value: unknown): QuarterVersion {
  return quarterVersion.parse(JSON.parse(String(value)));
}

function integrity(bytes: Uint8Array) {
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

function checked(value: unknown, expected: ReturnType<typeof integrity>): Buffer {
  if (!(value instanceof Uint8Array) || value.length !== expected.bytes || sha256(value) !== expected.sha256) {
    throw new Error("Выданный пакет не прошёл проверку целостности.");
  }
  return Buffer.from(value);
}

export class QuarterExportError extends Error {
  readonly code: "invalid" | "conflict" | "not_found";
  constructor(code: QuarterExportError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** Sources must read through the same SQLite connection and must not open nested transactions. */
export function createQuarterExport(db: ImportDatabase, sources: QuarterSources, acceptsTaxpayer: (scope: QuarterScope) => boolean) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_gestoria_exports (
      id TEXT PRIMARY KEY NOT NULL,
      project_id TEXT NOT NULL, taxpayer_id TEXT NOT NULL,
      year INTEGER NOT NULL, quarter INTEGER NOT NULL,
      version INTEGER NOT NULL,
      request_hash TEXT NOT NULL, metadata TEXT NOT NULL CHECK(json_valid(metadata)),
      xlsx BLOB NOT NULL, zip BLOB NOT NULL,
      UNIQUE(project_id, taxpayer_id, year, quarter, version)
    ) STRICT;
  `);
  const find = db.prepare("SELECT metadata, request_hash, xlsx, zip FROM ledger_gestoria_exports WHERE id=?");
  const scopeFilter = "WHERE project_id=? AND taxpayer_id=? AND year=? AND quarter=?";
  const latest = db.prepare(`SELECT max(version) AS version FROM ledger_gestoria_exports ${scopeFilter}`);
  const list = db.prepare(`SELECT metadata FROM ledger_gestoria_exports ${scopeFilter} ORDER BY version`);
  const insert = db.prepare(`INSERT INTO ledger_gestoria_exports
    (id, project_id, taxpayer_id, year, quarter, version, request_hash, metadata, xlsx, zip)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  return {
    readiness(actor: Actor | null, input: QuarterScope) {
      requireOwner(actor);
      const scope = quarterScope.parse(input);
      return acceptsTaxpayer(scope) ? quarterBilling(sources.billing, scope).readiness : { ready: false, invoices: [] };
    },
    issue(actor: Actor | null, input: QuarterRequest): QuarterVersion {
      const owner = requireOwner(actor);
      const request = quarterRequest.parse(input);
      const { id, projectId, taxpayerId, year, quarter } = request;
      request.accounts = [...new Set(request.accounts)].sort();
      request.expenseTax.sort((a, b) => a.expenseId < b.expenseId ? -1 : a.expenseId > b.expenseId ? 1 : 0);
      if (new Set(request.expenseTax.map(row => row.expenseId)).size !== request.expenseTax.length) {
        throw new Error("Для одного расхода указано несколько налоговых оценок.");
      }
      const requestHash = sha256(JSON.stringify(request));

      return registryTransaction(db, () => {
        const previous = find.get(id);
        if (previous) {
          if (previous.request_hash !== requestHash) throw new QuarterExportError("conflict", "Идентификатор уже занят другим квартальным пакетом.");
          const record = metadata(previous.metadata);
          checked(previous.xlsx, record.xlsx);
          checked(previous.zip, record.zip);
          return record;
        }
        const version = Number(latest.get(projectId, taxpayerId, year, quarter)?.version ?? 0) + 1;
        const issuedAt = new Date().toISOString();
        const { issued, readiness, difference } = quarterBilling(sources.billing, request);
        if (difference) throw new QuarterExportError("conflict", difference);
        if (!readiness.ready) throw new QuarterExportError("conflict", "Для выпуска пакета требуется выставленный счёт и отсутствие ожидаемых счетов.");
        if (!acceptsTaxpayer(request)) {
          throw new QuarterExportError("invalid", "Выберите налогоплательщика расчётного договора.");
        }
        const snapshot = quarterSnapshot(db, sources, owner, request, issued);
        const { xlsx, zip } = buildQuarterPackage(request, snapshot, version, issuedAt);
        const record = quarterVersion.parse({
          id, projectId, taxpayerId, year, quarter, version, issuedAt, issuedBy: owner.id,
          xlsx: integrity(xlsx), zip: integrity(zip),
        });
        insert.run(id, projectId, taxpayerId, year, quarter, version, requestHash, JSON.stringify(record), xlsx, zip);
        return record;
      });
    },
    read(actor: Actor | null, id: string) {
      requireOwner(actor);
      const row = find.get(recordId.parse(id));
      if (!row) return null;
      const record = metadata(row.metadata);
      return { metadata: record, xlsx: checked(row.xlsx, record.xlsx), zip: checked(row.zip, record.zip) };
    },
    archive(actor: Actor | null, id: string): QuarterVersion {
      const owner = requireOwner(actor);
      return registryTransaction(db, () => {
        const previous = find.get(recordId.parse(id));
        if (!previous) throw new QuarterExportError("not_found", "Версия квартального пакета не найдена.");
        const saved = metadata(previous.metadata);
        checked(previous.xlsx, saved.xlsx);
        checked(previous.zip, saved.zip);
        const linkId = `quarter-${sha256(id)}`;
        const link = db.prepare("SELECT body FROM ledger_tax_archive WHERE id=?").get(linkId);
        if (link) {
          const entry = archivedQuarter.safeParse(JSON.parse(String(link.body)));
          if (entry.success && entry.data.quarterId === id) return saved;
          throw new QuarterExportError("conflict", "Идентификатор уже занят другой записью архива AEAT.");
        }
        const { taxpayerId, year, quarter } = saved;
        const code = `${quarter}T`;
        const at = new Date().toISOString();
        const insertArchive = db.prepare(`INSERT INTO ledger_tax_archive
          (id,kind,period_id,body,content,author_id,recorded_at) VALUES (?,?,?,?,NULL,?,?)`);
        const period = db.prepare(`SELECT id FROM ledger_tax_archive WHERE kind='period'
          AND json_extract(body, '$.taxpayerId')=? AND json_extract(body, '$.year')=? AND json_extract(body, '$.code')=?`)
          .get(taxpayerId, year, code);
        const periodId = period ? String(period.id) : randomUUID();
        if (!period) {
          const record = archiveRecord.parse({ kind: "period", id: periodId, taxpayerId, year, code });
          insertArchive.run(periodId, record.kind, null, JSON.stringify(record), owner.id, at);
        }
        const entry = archivedQuarter.parse({ kind: "quarterExport", id: linkId, periodId, quarterId: id });
        insertArchive.run(linkId, entry.kind, periodId, JSON.stringify(entry), owner.id, at);
        return saved;
      });
    },
    archived(actor: Actor | null): QuarterVersion[] {
      requireOwner(actor);
      return db.prepare(`SELECT q.metadata FROM ledger_tax_archive a
        JOIN ledger_gestoria_exports q ON q.id=json_extract(a.body, '$.quarterId')
        WHERE a.kind='quarterExport' ORDER BY a.sequence DESC`).all().map(row => metadata(row.metadata));
    },
    list(actor: Actor | null, input: QuarterScope): QuarterVersion[] {
      requireOwner(actor);
      const { projectId, taxpayerId, year, quarter } = quarterScope.parse(input);
      return list.all(projectId, taxpayerId, year, quarter).map(row => metadata(row.metadata));
    },
  };
}
