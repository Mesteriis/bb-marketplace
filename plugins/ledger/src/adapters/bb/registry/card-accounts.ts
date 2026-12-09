// The business's accounts for its organisation card, read from «Банковские счета» (the one source of the IBAN, the BIC,
// the bank and its address, review 1 of the card): the choices masked for the screen; the full requisites only for the
// card's export, in the order of the card's links; the links checked at the write and at the export (review 2). Nothing is written.
import type { CardBank } from "../../../core/registry/card.ts";
import { openAccountStore } from "../accounts/store.ts";
import type { ImportDatabase } from "../import.ts";
import { RegistryError } from "../../../core/registry/model.ts";
import { kindOf } from "../../../core/accounts/model.ts";

export type CardAccountOption = { id: string; label: string; currency: string };

const day = (iso: string) => iso.split("-").reverse().join(".");

export function cardAccounts(db: ImportDatabase) {
  const exists = () => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'").get());
  /** Why an account may not stand in the business's card: «gone», or the rest of the sentence at the write and at the export. */
  const fit = (businessId: string, id: string): "gone" | { write: string; export: string } | null => {
    const stored = exists() ? openAccountStore(db).find(id) : null;
    const account = stored?.account;
    if (!stored || !account) return "gone";
    const fix = "Уберите его из карточки или привяжите открытый счёт.";
    // Small slice 14: a savings account is kept without requisites; said as such, not as «без IBAN».
    if (kindOf(account, stored.origin) === "savings") return { write: "— накопительный: он ведётся без реквизитов, в карточку его не привязать. Привяжите текущий счёт SEPA.",
      export: `— накопительный: он ведётся без реквизитов, в выгрузку не попадёт. ${fix}` };
    if (account.purpose !== "business") return { write: "— не счёт для бизнеса: к карточке предпринимателя привязываются только его счета для бизнеса.",
      export: `— не счёт для бизнеса: в выгрузку его реквизиты не попадут. ${fix}` };
    if (account.businessId && account.businessId !== businessId) return { write: "принадлежит другому предпринимателю.",
      export: `принадлежит другому предпринимателю: в выгрузку его реквизиты не попадут. ${fix}` };
    if (account.closedOn) return { write: `закрыт ${day(account.closedOn)}: привяжите открытый счёт.`,
      export: `закрыт ${day(account.closedOn)}: в выгрузку его реквизиты не попадут. ${fix}` };
    if (account.requisites?.scheme !== "sepa") return { write: "без IBAN: к карточке привязываются счета SEPA.",
      export: `без IBAN: в выгрузку его реквизиты не попадут. ${fix}` };
    return null;
  };
  return {
    /** Open SEPA accounts of the business's purpose (of this business, or of none named). */
    options(businessId: string): CardAccountOption[] {
      if (!exists()) return [];
      return openAccountStore(db).views().filter(view => view.purpose === "business" && !view.closedOn && view.scheme === "sepa"
        && (!view.businessId || view.businessId === businessId))
        .map(view => ({ id: view.id, label: `${view.bank} · ${view.currencies.join(", ")}${view.mask ? ` · ${view.mask}` : ""}`, currency: view.currencies[0] ?? "" }));
    },
    /** The linked accounts that still exist, by their bank and masked number, whatever their state now (small slice 9,
     *  item 3): the card names a link that stopped fitting by them. */
    linked(links: readonly { id: string }[]): { id: string; label: string }[] {
      if (!exists()) return [];
      const views = new Map(openAccountStore(db).views().map(view => [view.id, view]));
      return links.flatMap(link => {
        const view = views.get(link.id);
        return view ? [{ id: link.id, label: `${view.bank} · ${view.currencies.join(", ")}${view.mask ? ` · ${view.mask}` : ""}` }] : [];
      });
    },
    /**
     * Why the links may not be written (review 2 of the card), or null: each account exists, is an open SEPA account for
     * business, of this business or of none named — what `options` offers. Only the links not in the record before are
     * checked, so a link that stopped fitting later does not block an unrelated edit (the export refuses it instead).
     */
    writeRefusal(businessId: string, links: readonly { id: string }[], before: readonly { id: string }[] = []): string | null {
      for (const [index, link] of links.entries()) {
        if (before.some(old => old.id === link.id)) continue;
        const problem = fit(businessId, link.id);
        if (problem === "gone") return `Счёт ${index + 1} карточки не найден в «Банковских счетах».`;
        if (problem) return `Счёт ${index + 1} карточки ${problem.write}`;
      }
      return null;
    },
    /** The linked accounts' full requisites, as the card prints them, in the links' order; an account that stopped
     * fitting (closed, gone, another business's…) refuses the export by its place in the card, never printed. */
    banks(businessId: string, links: readonly { id: string; primary: boolean }[]): CardBank[] {
      const store = exists() ? openAccountStore(db) : null;
      return links.map((link, index) => {
        const problem = fit(businessId, link.id);
        if (problem === "gone") throw new RegistryError("invalid", `Счёт ${index + 1} карточки больше нет в «Банковских счетах»: выгрузка без него была бы неполной. `
          + "Уберите его из карточки или привяжите другой счёт.");
        if (problem) throw new RegistryError("invalid", `Счёт ${index + 1} карточки ${problem.export}`);
        const account = store!.find(link.id)!.account;
        const own = account.requisites as Extract<typeof account.requisites, { scheme: "sepa" }>;
        return { bank: account.bank, ...own.bankAddress ? { bankAddress: own.bankAddress } : {}, ...account.holder ? { holder: account.holder } : {},
          iban: own.iban, bic: own.bic, currency: account.currencies[0], primary: link.primary };
      });
    },
  };
}
