import { archiveInput, archiveRecord, requireArchiveOwner, TaxArchiveError, validateDeclarationEnded, validateDeclarationPeriod,
  type ArchiveInput, type ArchiveKind, type ArchiveRecord, type SubmissionPayload,
} from "../../../core/tax-archive/model.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";

type RecordOf<K extends ArchiveKind> = Extract<ArchiveRecord, { kind: K }>;
type Page = { after?: number; limit?: number; kind: ArchiveKind; periodId?: string };

const decode = (body: unknown) => archiveRecord.parse(JSON.parse(String(body)));

export function createTaxArchiveStore(db: ImportDatabase) {
  function find(id: string) {
    return db.prepare("SELECT body FROM ledger_tax_archive WHERE id=?").get(id);
  }

  function requireRecord<K extends ArchiveKind>(id: string, kind: K, periodId?: string): RecordOf<K> {
    const row = find(id);
    if (!row) throw new TaxArchiveError("not_found", "Связанная запись архива AEAT не найдена.");
    const record = decode(row.body);
    if (record.kind !== kind || (periodId !== undefined && (!("periodId" in record) || record.periodId !== periodId))) {
      throw new TaxArchiveError("invalid", "Связанная запись имеет другой тип или относится к другому налоговому периоду.");
    }
    return record as RecordOf<K>;
  }

  function validateReferences(input: ArchiveInput): void {
    if (input.kind === "period") {
      const match = db.prepare(`SELECT 1 FROM ledger_tax_archive WHERE kind='period'
        AND json_extract(body, '$.taxpayerId')=? AND json_extract(body, '$.year')=? AND json_extract(body, '$.code')=?`)
        .get(input.taxpayerId, input.year, input.code);
      if (match) throw new TaxArchiveError("conflict", "Этот налоговый период уже записан.");
      return;
    }
    const { periodId } = input;
    const period = requireRecord(periodId, "period");
    if ("documentId" in input) requireRecord(input.documentId, "document", periodId);
    if ("declarationId" in input) requireRecord(input.declarationId, "declaration", periodId);
    if (input.kind === "declaration") {
      validateDeclarationPeriod(input.model, period);
      // K3d-6b, decision 3: the day is Spain's civil one, whatever Ledger's zone is.
      validateDeclarationEnded(input.model, period, civilDay(new Date(), "Europe/Madrid"));
    }
    if (input.kind === "submission" && input.packageId !== null) {
      const exported = requireRecord(input.packageId, "package", periodId);
      if (exported.declarationId !== input.declarationId || Date.parse(input.submittedAt) < Date.parse(exported.exportedAt)) {
        throw new TaxArchiveError("invalid", "Подтверждение подачи не соответствует декларации или дате экспорта пакета.");
      }
      file(exported.id);
    }
    if (input.kind === "answer" && input.sentOn < requireRecord(input.requestId, "request", periodId).receivedOn) {
      throw new TaxArchiveError("invalid", "Ответ отправлен до получения требования.");
    }
  }

  function nextVersion(declarationId: string): number {
    const row = db.prepare(`SELECT max(json_extract(body, '$.version')) AS version FROM ledger_tax_archive
      WHERE kind='package' AND json_extract(body, '$.declarationId')=?`).get(declarationId);
    return Number(row?.version ?? 0) + 1;
  }

  function prepare(input: ArchiveInput, existing: ArchiveRecord | null) {
    if (input.kind !== "document" && input.kind !== "package") return { record: input, content: null };
    const { contentBase64, ...metadata } = input;
    const content = Buffer.from(contentBase64, "base64");
    const integrity = { bytes: content.length, sha256: sha256(content) };
    if (metadata.kind === "document") return { record: { ...metadata, ...integrity }, content };
    const version = existing?.kind === "package" ? existing.version : nextVersion(metadata.declarationId);
    return { record: { ...metadata, ...integrity, version }, content };
  }

  function file(id: string): { contentBase64: string } {
    const row = db.prepare("SELECT body, content FROM ledger_tax_archive WHERE id=?").get(id);
    const record = row && decode(row.body);
    if (!record || !("sha256" in record)) throw new TaxArchiveError("not_found", "Файл архива AEAT не найден.");
    const content = row?.content;
    if (!(content instanceof Uint8Array) || content.length !== record.bytes || sha256(content) !== record.sha256) {
      throw new Error("Файл архива AEAT не прошёл проверку целостности.");
    }
    return { contentBase64: Buffer.from(content).toString("base64") };
  }

  return {
    /** `after` runs in the same transaction once a new record is written (a filed 130 or 100 closes an IRPF period). */
    add(actor: Actor | null, data: ArchiveInput, after?: (record: ArchiveRecord) => void): ArchiveRecord {
      const author = requireArchiveOwner(actor);
      const input = archiveInput.parse(data);
      return registryTransaction(db, () => {
        const row = find(input.id);
        const existing = row ? decode(row.body) : null;
        const { record, content } = prepare(input, existing);
        const body = JSON.stringify(archiveRecord.parse(record));
        if (existing) {
          if (JSON.stringify(existing) !== body) throw new TaxArchiveError("conflict", "Идентификатор уже занят другой записью.");
          if (content !== null) file(record.id);
          return existing;
        }
        validateReferences(input);
        db.prepare(`INSERT INTO ledger_tax_archive (id, kind, period_id, body, content, author_id, recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(record.id, record.kind, "periodId" in record ? record.periodId : null,
          body, content, author.id, new Date().toISOString());
        after?.(record);
        return record;
      });
    },
    get(actor: Actor | null, id: string): ArchiveRecord | null {
      requireArchiveOwner(actor);
      const row = find(id);
      return row ? decode(row.body) : null;
    },
    list(actor: Actor | null, { after = 0, limit = 50, kind, periodId }: Page) {
      requireArchiveOwner(actor);
      if (periodId !== undefined) requireRecord(periodId, "period");
      const rows = periodId === undefined
        ? db.prepare(`SELECT sequence, body FROM ledger_tax_archive
          WHERE kind=? AND sequence>? ORDER BY sequence LIMIT ?`).all(kind, after, limit + 1)
        : db.prepare(`SELECT sequence, body FROM ledger_tax_archive
          WHERE period_id=? AND kind=? AND sequence>? ORDER BY sequence LIMIT ?`).all(periodId, kind, after, limit + 1);
      const page = rows.slice(0, limit);
      return { items: page.map(row => decode(row.body)), next: rows.length > limit ? Number(page.at(-1)?.sequence) : null };
    },
    file(actor: Actor | null, id: string) {
      requireArchiveOwner(actor);
      return file(id);
    },
    packagePayload(actor: Actor | null, id: string): SubmissionPayload {
      requireArchiveOwner(actor);
      const exported = requireRecord(id, "package");
      const period = requireRecord(exported.periodId, "period");
      const declaration = requireRecord(exported.declarationId, "declaration", period.id);
      return { schemaVersion: 1, period, declaration, package: exported, ...file(id) };
    },
  };
}
