// The final invoice of a termination: a draft from the closed calculation of the month the contract ends in — never
// issued, never numbered (a number is given only at issue). The draft's id is a uuid derived from the contract and the
// month (`finalInvoiceId`), so a repeated package returns the same draft; the package keeps the link. A month already
// invoiced is said so with its number and nothing is made or changed; a draft of the package issued and voided since is
// said so too, and no new draft is made. What the owner reads is Ledger's own phrase, never
// an exception's text.
import { createHash } from "node:crypto";
import { SettlementError } from "../../../core/settlements/payment.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { monthInvoiced } from "../billing/month-state.ts";
import type { ImportDatabase } from "../import.ts";
import { annulledInvoices } from "../invoices/annulled.ts";

/** `state` and `reference` of the invoice the request id names (a repeat returns the invoice made before, whatever became of it). */
type Drafts = { draftFromMonth(actor: Actor, requestId: string, contractId: string, month: string): { id: string; state?: string; reference?: string } };
/** The month's issued invoice: its number when Ledger issued it (`null` — issued the earlier way); `null` — not issued. */
type Issued = (contractId: string, month: string) => { reference: string | null } | null;

/** A uuid of version 8 (RFC 9562, custom) from the contract and the month. */
export function finalInvoiceId(contractId: string, month: string) {
  const hex = createHash("sha256").update(`ledger-contract-action-final-invoice\n${contractId}\n${month}`).digest("hex").slice(0, 32).split("");
  hex[12] = "8";
  hex[16] = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export function finalInvoiceDrafter(invoices: Drafts, actor: Actor, issued: Issued = () => null) {
  return (contractId: string, date: string): { invoiceId: string | null; note: string } => {
    const month = date.slice(0, 7);
    const shown = `${month.slice(5, 7)}.${month.slice(0, 4)}`;
    try {
      const done = issued(contractId, month);
      if (done) return { invoiceId: null, note: done.reference
        ? `Итоговый счёт за ${shown} уже выставлен: № ${done.reference}. Ledger ничего не создал и не менял.`
        : `Счёт за ${shown} уже выставлен. Ledger ничего не создал и не менял.` };
      const draft = invoices.draftFromMonth(actor, finalInvoiceId(contractId, month), contractId, month);
      // The package's own draft was issued and then voided (review 3): the void stands, nothing new is made.
      if (draft.state === "void") return { invoiceId: null,
        note: `Итоговый счёт за ${shown}${draft.reference ? ` № ${draft.reference}` : ""} аннулирован; новый черновик Ledger не создал — сделайте его в «Счетах».` };
      if (draft.state !== undefined && draft.state !== "draft") return { invoiceId: null,
        note: `Счёт за ${shown} уже выставлен. Ledger ничего не создал и не менял.` };
      return { invoiceId: draft.id, note: `Черновик итогового счёта за ${shown} создан в «Счетах»: не выпущен и без номера — проверьте и выпустите сами.` };
    } catch (error) {
      if (error instanceof SettlementError && error.code === "not_found") {
        return { invoiceId: null, note: `Месяц ${shown} ещё не закрыт: итоговый счёт за работы до даты расторжения сделайте в «Счетах» после закрытия месяца.` };
      }
      if (error instanceof SettlementError && error.code === "conflict") {
        return { invoiceId: null, note: `Черновик итогового счёта за ${shown} не создан: месяц уже занят другим счётом — проверьте «Счета».` };
      }
      return { invoiceId: null, note: `Черновик итогового счёта за ${shown} не создан: сделайте его в «Счетах».` };
    }
  };
}

/** The issued invoice of a contract's month, by the one definition of «месяц выставлен» (billing/month-state.ts): a Ledger
 * invoice holding the month's calculation line (not voided, not rectified to zero) with its number, or the earlier way. */
export function issuedFinalInvoice(db: ImportDatabase, invoices: { get(id: string): { reference?: string } | null }): Issued {
  return (contractId, month) => {
    if (!monthInvoiced(db, contractId, month)) return null;
    const annulled = annulledInvoices(db);
    const row = db.prepare(`SELECT i.id FROM ledger_invoices i, json_each(i.body, '$.fields.lines') line
      WHERE i.state='issued' AND json_extract(i.body, '$.fields.contractId')=? AND json_extract(line.value, '$.calculation.month')=?
      ORDER BY i.rowid`).all(contractId, month).find(item => !annulled.has(String(item.id)));
    return { reference: row ? invoices.get(String(row.id))?.reference ?? null : null };
  };
}
