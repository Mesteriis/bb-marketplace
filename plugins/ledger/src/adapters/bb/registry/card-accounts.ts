// The business's accounts for its organisation card, read from «Банковские счета» (the one source of the IBAN, the BIC,
// the bank and its address, review 1 of the card): the choices masked for the screen; the full requisites only for the
// card's export, in the order of the card's links. Nothing is written.
import type { CardBank } from "../../../core/registry/card.ts";
import { openAccountStore } from "../accounts/store.ts";
import type { ImportDatabase } from "../import.ts";

export type CardAccountOption = { id: string; label: string; currency: string };

export function cardAccounts(db: ImportDatabase) {
  const exists = () => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'").get());
  return {
    /** Open SEPA accounts of the business's purpose (of this business, or of none named). */
    options(businessId: string): CardAccountOption[] {
      if (!exists()) return [];
      return openAccountStore(db).views().filter(view => view.purpose === "business" && !view.closedOn && view.scheme === "sepa"
        && (!view.businessId || view.businessId === businessId))
        .map(view => ({ id: view.id, label: `${view.bank} · ${view.currencies.join(", ")}${view.mask ? ` · ${view.mask}` : ""}`, currency: view.currencies[0] ?? "" }));
    },
    /** The linked accounts' full requisites, as the card prints them; an account gone or without requisites is left out. */
    banks(links: readonly { id: string; primary: boolean }[]): CardBank[] {
      if (!exists()) return [];
      const store = openAccountStore(db);
      return links.flatMap(link => {
        const account = store.find(link.id)?.account;
        const own = account?.requisites;
        if (!account || own?.scheme !== "sepa") return [];
        return [{ bank: account.bank, ...own.bankAddress ? { bankAddress: own.bankAddress } : {}, ...account.holder ? { holder: account.holder } : {},
          iban: own.iban, bic: own.bic, currency: account.currencies[0], primary: link.primary }];
      });
    },
  };
}
