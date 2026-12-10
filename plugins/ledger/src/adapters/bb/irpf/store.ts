// Persistence of the owner's word for «IRPF»: one upsert per kind, a repeat of the same word is not a change.
import { fixedAsset, type FixedAsset } from "../../../core/irpf/assets.ts";
import { irpfYearSettings, type IrpfYearSettings } from "../../../core/irpf/settings.ts";
import { z } from "zod";
import type { ImportDatabase } from "../import.ts";
import { spainJournalTable } from "../spain-tax/schema.ts";
import { lowValueRule, type LowValueRule } from "../../../core/irpf/low-value.ts";
import { irpfAssetsTable, irpfRulesTable, irpfTablesDdl, irpfYearsTable } from "./schema.ts";
import { redactJournals } from "../registry/journal-privacy.ts";
import { registryTransaction } from "../registry/migration.ts";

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

const shareAction = "irpf.withholdingShare";
const shareEntry = z.strictObject({ year: z.int().min(2000).max(2100), bps: z.int().min(0).max(10_000).nullable() });
const parseDetail = (value: unknown) => {
  try {
    return JSON.parse(String(value)) as unknown;
  } catch {
    return null;
  }
};

/** A store row that no longer reads: escaso valor versions of a development build before 8fa84d00. Refused, never dropped. */
export class IrpfFormatError extends Error {}
const oldRulesFormat = "Версии порога escaso valor в формате промежуточной сборки (до 8fa84d00) не читаются: живых данных этого формата нет — восстановите копию 56170d9f или более новую и задайте версии заново.";

export function openIrpfStore(db: ImportDatabase) {
  // The table of the builds before 8fa84d00 was keyed by «from»: empty — made again; with rows — refused below.
  const columns = db.prepare(`SELECT name FROM pragma_table_info('${irpfRulesTable}')`).all().map(row => String(row.name));
  if (columns.includes("from") && !columns.includes("id") && !db.prepare(`SELECT 1 FROM ${irpfRulesTable} LIMIT 1`).get()) {
    db.exec(`DROP TABLE ${irpfRulesTable}`);
  }
  // Earlier versions kept personal values in the «IRPF» journal entries: rewritten once without them.
  registryTransaction(db, () => redactJournals(db, spainJournalTable));
  const oldTable = () => !db.prepare(`SELECT name FROM pragma_table_info('${irpfRulesTable}')`).all().some(row => row.name === "id");
  db.exec(irpfTablesDdl);
  return {
    assets: rows<FixedAsset>(db, irpfAssetsTable, "id", value => fixedAsset.safeParse(value).data, value => value.id),
    years: rows<IrpfYearSettings>(db, irpfYearsTable, "year", value => irpfYearSettings.safeParse(value).data, value => value.year),
    rules: {
      ...rows<LowValueRule>(db, irpfRulesTable, "id", value => lowValueRule.safeParse(value).data, value => value.id),
      /** Every stored version; one that does not read is a refusal, never a silent drop. */
      all(): LowValueRule[] {
        if (oldTable()) throw new IrpfFormatError(oldRulesFormat);
        return db.prepare(`SELECT id, body FROM ${irpfRulesTable} ORDER BY id`).all().map(row => {
          const parsed = lowValueRule.safeParse(JSON.parse(String(row.body))).data;
          if (!parsed || parsed.id !== row.id) throw new IrpfFormatError(oldRulesFormat);
          return parsed;
        });
      },
    },
    /**
     * Art. 109.1 RIRPF, the owner's share of last year's income with a withholding, by year (review A, finding 2): entries
     * of the tax journal, the last one of a year wins (`null` — taken away). Not in the year's row: builds up to 1310a0e3
     * read that row by its strict layout and would drop it whole; they pass by an action they do not know, and their
     * save of the year's row leaves these entries as they are. A copy carries them in the journal's table.
     */
    shares: {
      all(): Map<number, number> {
        const shares = new Map<number, number>();
        for (const row of db.prepare(`SELECT detail FROM ${spainJournalTable} WHERE action=? ORDER BY sequence`).all(shareAction)) {
          const detail = shareEntry.safeParse(parseDetail(row.detail)).data;
          if (!detail) continue;
          if (detail.bps === null) shares.delete(detail.year);
          else shares.set(detail.year, detail.bps);
        }
        return shares;
      },
      save(actor: string, year: number, bps: number | undefined) {
        if (this.all().get(year) === bps) return false;
        db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
          .run(actor, new Date().toISOString(), shareAction, JSON.stringify({ year, bps: bps ?? null }));
        return true;
      },
    },
    /** The journal of one action, oldest first. */
    journal(action: string): { at: string; detail: unknown }[] {
      return db.prepare(`SELECT at, detail FROM ${spainJournalTable} WHERE action=? ORDER BY at, rowid`).all(action).map(row => {
        try {
          return { at: String(row.at), detail: JSON.parse(String(row.detail)) as unknown };
        } catch {
          return { at: String(row.at), detail: null };
        }
      });
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type IrpfStore = ReturnType<typeof openIrpfStore>;
