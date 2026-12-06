// The owner's word on what paid a tax obligation that «требует сверки»: the bank debits he chose, «оплачено иначе» or
// «не оплачено». One record per obligation, written idempotently and journalled in the tax journal; removing it gives the
// obligation back to the automatic distribution. Filed and closed periods keep their figures: only the payment changes.
import { taxLinkInput, taxObligationKey, type TaxLinkInput } from "../../../core/budget/contract.ts";
import type { TaxLink } from "../../../core/taxes/settlement.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { spainJournalTable } from "../spain-tax/schema.ts";

export const taxLinksTable = "ledger_tax_payment_links";
export const taxLinksTables = [taxLinksTable] as const;
export const taxLinksDdl = `
  CREATE TABLE IF NOT EXISTS ${taxLinksTable} (
    obligation TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)), at TEXT NOT NULL
  ) STRICT;`;

const obligationKey = taxObligationKey;
export { taxLinkInput, type TaxLinkInput };

export class TaxLinkError extends Error {
  readonly code: "invalid" | "conflict";
  constructor(code: "invalid" | "conflict", message: string) {
    super(message);
    this.code = code;
  }
}

export function openTaxLinks(db: ImportDatabase) {
  db.exec(taxLinksDdl);
  const read = (): TaxLink[] => db.prepare(`SELECT body FROM ${taxLinksTable} ORDER BY obligation`).all().flatMap(row => {
    const parsed = taxLinkInput.safeParse(parseJson(row.body)).data;
    return parsed ? [parsed] : [];
  });
  const sameDebits = (a: readonly { account: string; id: string }[], b: readonly { account: string; id: string }[]) =>
    JSON.stringify([...a].map(row => `${row.account}\u0000${row.id}`).sort()) === JSON.stringify([...b].map(row => `${row.account}\u0000${row.id}`).sort());
  // The tax journal of «Налоги Испании» (its store creates the table at start-up).
  const journal = (actor: string, action: string, detail: unknown) => {
    db.prepare(`INSERT INTO ${spainJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actor, new Date().toISOString(), action, JSON.stringify(detail));
  };
  return {
    all: read,
    /**
     * The owner's word on one obligation. `known` — the obligations of the current distribution and the bank tax debits:
     * a word on an obligation Ledger does not show, or on a debit that is no tax payment, is refused; a debit already chosen
     * for another obligation is a conflict. The same word again changes nothing.
     */
    save(actor: string, value: TaxLinkInput, known: { obligations: ReadonlySet<string>; debits: ReadonlySet<string>;
      twins?: ReadonlyMap<string, string | null> }) {
      const link = taxLinkInput.parse(value);
      return registryTransaction(db, () => {
        if (!known.obligations.has(link.obligation)) throw new TaxLinkError("invalid", "Такого налогового срока в расчёте нет.");
        if ("debits" in link) {
          for (const ref of link.debits) {
            if (!known.debits.has(`${ref.account}\u0000${ref.id}`)) throw new TaxLinkError("invalid", "Это не налоговое списание выписки.");
            const twin = known.twins?.get(`${ref.account}\u0000${ref.id}`);
            if (twin !== undefined && twin !== link.obligation) {
              throw new TaxLinkError("conflict", `Это списание — платёж из архива AEAT${twin ? ` за ${twin}` : ""}: выбрать его для другого срока нельзя. Если в архиве ошибка — исправьте запись архива.`);
            }
            const other = read().find(row => row.obligation !== link.obligation && "debits" in row
              && row.debits.some(item => item.account === ref.account && item.id === ref.id));
            if (other) throw new TaxLinkError("conflict", `Это списание уже выбрано для срока ${other.obligation}.`);
          }
        }
        const before = read().find(row => row.obligation === link.obligation) ?? null;
        const same = before && ("mark" in before && "mark" in link ? before.mark === link.mark
          : "debits" in before && "debits" in link ? sameDebits(before.debits, link.debits) : false);
        if (same) return { changed: false };
        const at = new Date().toISOString();
        db.prepare(`INSERT INTO ${taxLinksTable} (obligation, body, at) VALUES (?, ?, ?)
          ON CONFLICT(obligation) DO UPDATE SET body=excluded.body, at=excluded.at`).run(link.obligation, JSON.stringify(link), at);
        journal(actor, "taxes.link", { before, after: link });
        return { changed: true };
      });
    },
    /** The obligation goes back to the automatic distribution; nothing to remove — no change. */
    remove(actor: string, obligation: string) {
      const key = obligationKey.parse(obligation);
      return registryTransaction(db, () => {
        const before = read().find(row => row.obligation === key) ?? null;
        if (!before) return { changed: false };
        db.prepare(`DELETE FROM ${taxLinksTable} WHERE obligation=?`).run(key);
        journal(actor, "taxes.unlink", { before });
        return { changed: true };
      });
    },
  };
}
export type TaxLinks = ReturnType<typeof openTaxLinks>;

/** Backup check: every row reads as the owner's word under its own obligation. */
export function verifyTaxLinkRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT obligation, body FROM main.${taxLinksTable}`).all()) {
    const parsed = taxLinkInput.safeParse(parseJson(row.body)).data;
    requireIntegrity(parsed?.obligation === row.obligation);
  }
}
