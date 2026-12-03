// Persistence of the owner's subscription decisions and their journal.
import { decision, type Decision } from "../../../core/subscriptions/model.ts";
import type { ImportDatabase } from "../import.ts";
import { subscriptionDecisionsTable, subscriptionJournalTable, subscriptionTablesDdl } from "./schema.ts";

export function openSubscriptionStore(db: ImportDatabase) {
  db.exec(subscriptionTablesDdl);
  return {
    /** Stored decisions; a body that no longer reads (never written by this version) is skipped. */
    decisions(): Decision[] {
      return db.prepare(`SELECT id, body FROM ${subscriptionDecisionsTable} ORDER BY id`).all().flatMap(row => {
        try {
          const parsed = decision.safeParse(JSON.parse(String(row.body)));
          return parsed.success && parsed.data.id === row.id ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
    },
    /** Writes a decision; false when it is the same as the stored one (a repeat). */
    save(value: Decision) {
      const body = JSON.stringify(decision.parse(value));
      const known = db.prepare(`SELECT body FROM ${subscriptionDecisionsTable} WHERE id=?`).get(value.id);
      if (known?.body === body) return false;
      db.prepare(`INSERT INTO ${subscriptionDecisionsTable} (id, body, at) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET body=excluded.body, at=excluded.at`).run(value.id, body, new Date().toISOString());
      return true;
    },
    /** Removes a decision; false when there was none. */
    remove(id: string) {
      const known = Boolean(db.prepare(`SELECT 1 FROM ${subscriptionDecisionsTable} WHERE id=?`).get(id));
      db.prepare(`DELETE FROM ${subscriptionDecisionsTable} WHERE id=?`).run(id);
      return known;
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${subscriptionJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type SubscriptionStore = ReturnType<typeof openSubscriptionStore>;
