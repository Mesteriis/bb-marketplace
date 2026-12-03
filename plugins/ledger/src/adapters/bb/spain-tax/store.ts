// Persistence of the owner's word for «Налоги Испании»: one upsert per kind, a repeat of the same word is not a change.
import type { z } from "zod";
import { filedInput, type FiledInput } from "../../../core/spain-tax/contract.ts";
import { invoiceDecision, invoiceId, type InvoiceDecision } from "../../../core/spain-tax/invoices.ts";
import { taxResidence, type TaxResidence } from "../../../core/spain-tax/residence.ts";
import { supplierDecision, type SupplierDecision } from "../../../core/spain-tax/suppliers.ts";
import type { ImportDatabase } from "../import.ts";
import { spainFiledTable, spainInvoicesTable, spainJournalTable, spainSuppliersTable, spainTaxTablesDdl, taxResidenceTable } from "./schema.ts";

function table<T>(db: ImportDatabase, name: string, column: string, schema: z.ZodType<T>, keyOf: (value: T) => string | number) {
  return {
    /** Stored rows; a body that no longer reads (never written by this version) is skipped. */
    all(): T[] {
      return db.prepare(`SELECT ${column} AS key, body FROM ${name} ORDER BY ${column}`).all().flatMap(row => {
        try {
          const parsed = schema.safeParse(JSON.parse(String(row.body)));
          return parsed.success && keyOf(parsed.data) === row.key ? [parsed.data] : [];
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

export function openSpainTaxStore(db: ImportDatabase) {
  db.exec(spainTaxTablesDdl);
  return {
    suppliers: table<SupplierDecision>(db, spainSuppliersTable, "key", supplierDecision, value => value.key),
    invoices: table<InvoiceDecision>(db, spainInvoicesTable, "id", invoiceDecision, invoiceId),
    filed: table<FiledInput>(db, spainFiledTable, "declaration_id", filedInput, value => value.declarationId),
    residence: table<TaxResidence>(db, taxResidenceTable, "year", taxResidence, value => value.year),
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type SpainTaxStore = ReturnType<typeof openSpainTaxStore>;
