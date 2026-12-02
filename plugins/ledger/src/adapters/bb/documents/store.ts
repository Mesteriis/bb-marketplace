import {
  document, maxDocumentBytes, unsupportedDocument, type ArchivedDocument, type DocumentFilter,
  type DocumentInput, type DocumentPage,
} from "../../../core/documents/model.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { decodeDocument } from "./format.ts";

export class DocumentError extends Error {
  readonly code: "invalid" | "not_found" | "conflict";
  constructor(code: DocumentError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export function openDocumentStore(db: ImportDatabase) {
  db.exec(`CREATE TABLE IF NOT EXISTS ledger_documents (
    id TEXT PRIMARY KEY, details TEXT NOT NULL CHECK(json_valid(details)), bytes BLOB NOT NULL
  ) STRICT`);
  const metadata = db.prepare("SELECT details FROM ledger_documents WHERE id=?");
  const file = db.prepare("SELECT details, bytes FROM ledger_documents WHERE id=?");
  const list = db.prepare("SELECT id, details FROM ledger_documents WHERE id>? ORDER BY id LIMIT 100");
  const insert = db.prepare("INSERT INTO ledger_documents (id, details, bytes) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING id");
  const close = db.prepare(`UPDATE ledger_documents SET details=json_set(details, '$.closedAt', ?)
    WHERE id=? AND json_type(details, '$.closedAt')='null'`);

  function read(id: string, row: Record<string, unknown> | undefined): ArchivedDocument {
    if (!row) throw new DocumentError("not_found", "Документ не найден.");
    const saved = document.parse(JSON.parse(String(row.details)));
    if (saved.id !== id) throw new DocumentError("invalid", "Нарушена целостность документа.");
    return saved;
  }

  return {
    add({ contentBase64, ...input }: DocumentInput) {
      const padding = contentBase64.endsWith("==") ? 2 : contentBase64.endsWith("=") ? 1 : 0;
      if (contentBase64.length * 0.75 - padding > maxDocumentBytes) {
        throw new DocumentError("invalid", "Файл должен быть не больше 5 МиБ.");
      }
      const decoded = decodeDocument(contentBase64);
      if (!decoded) throw new DocumentError("invalid", unsupportedDocument);
      const saved = document.parse({ ...input, contentType: decoded.format, bytes: decoded.bytes.length,
        sha256: sha256(decoded.bytes), addedAt: new Date().toISOString(), closedAt: null });
      if (!insert.get(saved.id, JSON.stringify(saved), decoded.bytes)) {
        throw new DocumentError("conflict", "Документ с таким идентификатором уже существует.");
      }
      return saved;
    },
    list({ query, includeClosed, after }: DocumentFilter): DocumentPage {
      const needle = query?.trim().toLowerCase();
      const items: ArchivedDocument[] = [];
      let cursor = after ?? "";
      for (;;) {
        const batch = list.all(cursor);
        for (const row of batch) {
          const saved = read(String(row.id), row);
          if (!includeClosed && saved.closedAt) continue;
          if (needle && ![saved.title, saved.counterparty, saved.note].some(value => value?.toLowerCase().includes(needle))) continue;
          if (items.length === 50) return { items, next: items[items.length - 1].id };
          items.push(saved);
        }
        if (batch.length < 100) break;
        cursor = String(batch[batch.length - 1].id);
      }
      return { items, next: null };
    },
    file(id: string) {
      const row = file.get(id);
      const saved = read(id, row);
      const bytes = row?.bytes;
      if (!(bytes instanceof Uint8Array) || bytes.length !== saved.bytes || sha256(bytes) !== saved.sha256) {
        throw new DocumentError("invalid", "Нарушена целостность файла документа.");
      }
      return Buffer.from(bytes).toString("base64");
    },
    close(id: string) {
      close.run(new Date().toISOString(), id);
      return read(id, metadata.get(id));
    },
  };
}
