// Persistence of the owner's word for «Налоги Испании»: one upsert per kind, a repeat of the same word is not a change.
import type { z } from "zod";
import { filedInput, type FiledInput } from "../../../core/spain-tax/contract.ts";
import { invoiceDecision, invoiceId, readInvoiceDecision, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { readResidence, taxResidence, type TaxResidence } from "../../../core/spain-tax/residence.ts";
import { supplierDecision, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import type { ImportDatabase } from "../import.ts";
import { spainFiledTable, spainInvoicesTable, spainJournalTable, spainSuppliersTable, spainTaxTablesDdl, taxResidenceTable } from "./schema.ts";

function table<T>(db: ImportDatabase, name: string, column: string, schema: z.ZodType<T>, keyOf: (value: T) => string | number,
  read: (value: unknown) => T | null = value => schema.safeParse(value).data ?? null) {
  return {
    /** Stored rows; a body that no longer reads (never written by this version) is skipped. */
    all(): T[] {
      return db.prepare(`SELECT ${column} AS key, body FROM ${name} ORDER BY ${column}`).all().flatMap(row => {
        try {
          const parsed = read(JSON.parse(String(row.body)));
          return parsed !== null && keyOf(parsed) === row.key ? [parsed] : [];
        } catch {
          return [];
        }
      });
    },
    /** Writes a row; false when it is the same as the stored one. */
    save(value: T) {
      const body = JSON.stringify(schema.parse(value));
      const key = keyOf(value);
      if (db.prepare(`SELECT body FROM ${name} WHERE ${column}=?`).get(key)?.body === body) return false;
      db.prepare(`INSERT INTO ${name} (${column}, body, at) VALUES (?, ?, ?)
        ON CONFLICT(${column}) DO UPDATE SET body=excluded.body, at=excluded.at`).run(key, body, new Date().toISOString());
      return true;
    },
  };
}

/** Regime 4 was `non_eu_reverse` up to af0c7694: stored decisions take its new name, nothing else changes. */
export function migrateInvoiceRegimes(db: ImportDatabase) {
  db.prepare(`UPDATE ${spainInvoicesTable} SET body=json_set(body, '$.regime', 'foreign_reverse')
    WHERE json_extract(body, '$.regime')='non_eu_reverse'`).run();
}

/** Residence of slices A and B (one country a year) becomes the status by country, nothing lost. */
export function migrateResidence(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT year, body FROM ${taxResidenceTable}`).all()) {
    const body = JSON.parse(String(row.body)) as unknown;
    if (taxResidence.safeParse(body).success) continue;
    const read = readResidence(body);
    if (read) db.prepare(`UPDATE ${taxResidenceTable} SET body=? WHERE year=?`).run(JSON.stringify(read), Number(row.year));
  }
}

export function openSpainTaxStore(db: ImportDatabase) {
  db.exec(spainTaxTablesDdl);
  migrateInvoiceRegimes(db);
  migrateResidence(db);
  return {
    suppliers: table<SupplierDecision>(db, spainSuppliersTable, "key", supplierDecision, value => value.key),
    invoices: table<InvoiceDecision>(db, spainInvoicesTable, "id", invoiceDecision, invoiceId, readInvoiceDecision),
    filed: table<FiledInput>(db, spainFiledTable, "declaration_id", filedInput, value => value.declarationId),
    residence: table<TaxResidence>(db, taxResidenceTable, "year", taxResidence, value => value.year, readResidence),
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type SpainTaxStore = ReturnType<typeof openSpainTaxStore>;
