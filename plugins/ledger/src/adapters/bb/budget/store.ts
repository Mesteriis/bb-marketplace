// Persistence of the budget's limits, the «обязательный» marks and their journal.
import type { LimitVersion } from "../../../core/budget/limits.ts";
import type { Region } from "../../../core/personal/summary.ts";
import type { ImportDatabase } from "../import.ts";
import { budgetJournalTable, budgetLimitsTable, budgetMandatoryTable, budgetTablesDdl } from "./schema.ts";

export function openBudgetStore(db: ImportDatabase) {
  db.exec(budgetTablesDdl);
  return {
    limits(): (LimitVersion & { at: string })[] {
      return db.prepare(`SELECT region, currency, category, from_month, minor, at FROM ${budgetLimitsTable}
        ORDER BY region, currency, category, from_month`).all().map(row => ({
        region: row.region as Region, currency: String(row.currency), category: String(row.category), from: String(row.from_month),
        minor: row.minor === null ? null : String(row.minor), at: String(row.at),
      }));
    },
    saveLimit(author: string, value: LimitVersion) {
      db.prepare(`INSERT INTO ${budgetLimitsTable} (region, currency, category, from_month, minor, author, at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(region, currency, category, from_month) DO UPDATE SET minor=excluded.minor, author=excluded.author, at=excluded.at`)
        .run(value.region, value.currency, value.category, value.from, value.minor, author, new Date().toISOString());
    },
    mandatory(): Map<string, boolean> {
      return new Map(db.prepare(`SELECT subscription_id, mandatory FROM ${budgetMandatoryTable}`).all()
        .map(row => [String(row.subscription_id), row.mandatory === 1]));
    },
    setMandatory(author: string, id: string, value: boolean | null) {
      if (value === null) db.prepare(`DELETE FROM ${budgetMandatoryTable} WHERE subscription_id=?`).run(id);
      else {
        db.prepare(`INSERT INTO ${budgetMandatoryTable} (subscription_id, mandatory, author, at) VALUES (?, ?, ?, ?)
          ON CONFLICT(subscription_id) DO UPDATE SET mandatory=excluded.mandatory, author=excluded.author, at=excluded.at`)
          .run(id, value ? 1 : 0, author, new Date().toISOString());
      }
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${budgetJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type BudgetStore = ReturnType<typeof openBudgetStore>;
