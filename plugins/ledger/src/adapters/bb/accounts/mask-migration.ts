// Card numbers in descriptions stored before masking existed keep only their last four digits. Identifiers do not
// change. An operation already in a confirmed invoice payment is left as is: its receipt signs the description.
import { maskCards } from "../../../core/accounts/statement.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { ownerAccountJournalTable } from "./schema.ts";

export function maskStoredCards(db: ImportDatabase, actorId: string) {
  const rows = db.prepare(`SELECT o.account, o.id, o.description FROM ledger_bank_operations o
    -- Four digits in a row at least: grouped card numbers («5500 0055 5555 5559») are checked by maskCards itself.
    WHERE o.description GLOB '*[0-9][0-9][0-9][0-9]*'
      AND NOT EXISTS (SELECT 1 FROM ledger_bank_payments p WHERE p.account=o.account AND p.id=o.id)
    ORDER BY o.account, o.id`).all()
    .map(row => ({ account: String(row.account), id: String(row.id), description: String(row.description) }))
    .filter(row => maskCards(row.description) !== row.description);
  if (!rows.length) return 0;
  registryTransaction(db, () => {
    const update = db.prepare("UPDATE ledger_bank_operations SET description=? WHERE account=? AND id=?");
    const changed = new Map<string, string[]>();
    for (const row of rows) {
      update.run(maskCards(row.description), row.account, row.id);
      changed.set(row.account, [...changed.get(row.account) ?? [], row.id]);
    }
    const note = db.prepare(`INSERT INTO ${ownerAccountJournalTable} (actor_id, at, account, action, view) VALUES (?, ?, ?, 'maskCards', ?)`);
    for (const [account, operations] of changed) note.run(actorId, new Date().toISOString(), account, JSON.stringify({ operations }));
  });
  return rows.length;
}
