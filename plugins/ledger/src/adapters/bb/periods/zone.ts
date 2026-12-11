// Ledger's time zone as the server has it (the business card's, followed after a restore or an edit of the card): the
// writers ask the period gate and the journal reads the freezes' days without it at hand, so the server sets it here.
// Until then — the accounting core's zone.
import { ledgerTimeZone } from "../../../core/settlements/ledger-day.ts";

let zone = ledgerTimeZone;
export function useLedgerZone(next: string) {
  zone = next;
}
export const ledgerZoneNow = () => zone;
