// Persistence of the owner's word for «IRPF»: one upsert per kind, a repeat of the same word is not a change.
import { fixedAsset, type FixedAsset } from "../../../core/irpf/assets.ts";
import { irpfYearSettings, type IrpfYearSettings } from "../../../core/irpf/settings.ts";
import type { ImportDatabase } from "../import.ts";
import { spainJournalTable } from "../spain-tax/schema.ts";
import { lowValueRule, type LowValueRule } from "../../../core/irpf/low-value.ts";
import { irpfAssetsTable, irpfRulesTable, irpfTablesDdl, irpfYearsTable } from "./schema.ts";

function rows<T>(db: ImportDatabase, name: string, column: string, read: (value: unknown) => T | undefined, keyOf: (value: T) => string | number) {
  return {
    all(): T[] {
      return db.prepare(`SELECT ${column} AS key, body FROM ${name} ORDER BY ${column}`).all().flatMap(row => {
        try {
          const parsed = read(JSON.parse(String(row.body)));
          return parsed !== undefined && keyOf(parsed) === row.key ? [parsed] : [];
        } catch {
          return [];
        }
      });
    },
    save(value: T) {
      const body = JSON.stringify(value);
      const key = keyOf(value);
      if (db.prepare(`SELECT body FROM ${name} WHERE ${column}=?`).get(key)?.body === body) return false;
      db.prepare(`INSERT INTO ${name} (${column}, body, at) VALUES (?, ?, ?)
        ON CONFLICT(${column}) DO UPDATE SET body=excluded.body, at=excluded.at`).run(key, body, new Date().toISOString());
      return true;
    },
    remove(key: string | number) {
      if (!db.prepare(`SELECT 1 FROM ${name} WHERE ${column}=?`).get(key)) return false;
      db.prepare(`DELETE FROM ${name} WHERE ${column}=?`).run(key);
      return true;
    },
  };
}

export function openIrpfStore(db: ImportDatabase) {
  db.exec(irpfTablesDdl);
  return {
    assets: rows<FixedAsset>(db, irpfAssetsTable, "id", value => fixedAsset.safeParse(value).data, value => value.id),
    years: rows<IrpfYearSettings>(db, irpfYearsTable, "year", value => irpfYearSettings.safeParse(value).data, value => value.year),
    rules: rows<LowValueRule>(db, irpfRulesTable, '"from"', value => lowValueRule.safeParse(value).data, value => value.from),
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type IrpfStore = ReturnType<typeof openIrpfStore>;
