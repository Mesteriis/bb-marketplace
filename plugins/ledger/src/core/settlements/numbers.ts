// One number, two invoices: a carried-over MacTower invoice with the number and year of one issued in Ledger for the
// same contract. The same currency and total — one document: the Ledger invoice acts, the carried-over one is replaced
// by it. Otherwise it is a conflict of numbers, never a silent replacement: until the owner decides, the invoice the
// register posted first acts (the Ledger one when neither is posted) and the other waits, posting nothing; the owner
// chooses «Ledger», «imported» or «both» (two different invoices), and the choice stays until a new one.

import { reconciliationInvoiceNumber } from "../reconciliation/invoice.ts";
import { checkRegister, registerState, type StoredMove } from "./corrections.ts";
import type { Move } from "./posting.ts";

export type NumberChoice = "ledger" | "imported" | "both";
export const numberChoices = ["ledger", "imported", "both"] as const;

export type NumberedInvoice = {
  id: string; source: "issued" | "manual" | "imported"; contractId: string | null; year: number; number: string;
  currency: string; totalMinor: string; issuedOn: string;
  /** A Ledger invoice numbered by the contract's series / a carried-over one outside it (K1c): the same document or two, never a conflict. */
  series?: boolean; outOfSeries?: boolean;
};

export type NumberConflict = {
  contractId: string; year: number; number: string; choice: NumberChoice | null;
  ledger: { id: string; currency: string; totalMinor: string }; imported: { id: string; currency: string; totalMinor: string };
};

/** The key of a number: contract, year and the number as the bank reconciliation reads it. */
export function numberKey(contractId: string, year: number, number: string) {
  return JSON.stringify([contractId, year, String(reconciliationInvoiceNumber(number))]);
}

/**
 * For each pair: who replaces whom (`replaced`: the one no longer in force → the one in force, on the later date),
 * who waits for the owner (`held`: posts nothing, its payments go to the acting one), the same documents carried over
 * twice (`duplicates`) and every conflict with the owner's choice (`null` — not decided).
 * `postedAt(id)` — where the invoice's own move stands in the register (insertion order), `null` if never posted.
 */
export function numberIdentity(invoices: readonly NumberedInvoice[], decisions: ReadonlyMap<string, NumberChoice>,
  postedAt: (id: string) => number | null) {
  const replaced = new Map<string, { by: string; on: string }>();
  const held = new Map<string, string>();
  const duplicates: string[] = [];
  const conflicts: NumberConflict[] = [];
  const ledger = new Map<string, NumberedInvoice>();
  for (const row of invoices) if (row.source !== "imported" && row.contractId) ledger.set(numberKey(row.contractId, row.year, row.number), row);
  for (const imported of invoices) {
    if (imported.source !== "imported" || !imported.contractId) continue;
    const key = numberKey(imported.contractId, imported.year, imported.number);
    const own = ledger.get(key);
    if (!own) continue;
    const on = imported.issuedOn > own.issuedOn ? imported.issuedOn : own.issuedOn;
    if (own.currency === imported.currency && own.totalMinor === imported.totalMinor) {
      replaced.set(imported.id, { by: own.id, on });
      duplicates.push(imported.id);
      continue;
    }
    // Outside the series (K1c): a different carried-over invoice of a number the series gave is its own document.
    if (own.series && imported.outOfSeries) continue;
    const choice = decisions.get(key) ?? null;
    conflicts.push({ contractId: imported.contractId, year: imported.year, number: own.number, choice,
      ledger: { id: own.id, currency: own.currency, totalMinor: own.totalMinor },
      imported: { id: imported.id, currency: imported.currency, totalMinor: imported.totalMinor } });
    if (choice === "ledger") replaced.set(imported.id, { by: own.id, on });
    else if (choice === "imported") replaced.set(own.id, { by: imported.id, on });
    else if (choice === null) {
      const first = postedAt(imported.id);
      const second = postedAt(own.id);
      // The one posted first stays in the register; the Ledger invoice when neither (or both at once) was posted.
      if (first !== null && (second === null || first < second)) held.set(own.id, imported.id);
      else held.set(imported.id, own.id);
    }
  }
  return { replaced, held, duplicates, conflicts };
}

/** The moves a word on a pair posts: the two invoices' own and every payment or offset that touches either of them. */
export function decisionFilter(stored: readonly Move[], expected: readonly Move[], pair: ReadonlySet<string>) {
  const invoiceLayer = (move: Move) => move.kind === "invoice" || move.kind === "void";
  const ours = (move: Move) => move.invoiceId !== null && pair.has(move.invoiceId);
  // Payments and offsets standing on either invoice; an invoice's void names its replacement, so it counts by its invoice.
  const touching = new Set([...expected, ...stored].filter(move => ours(move) && !invoiceLayer(move)).map(move => move.document));
  return (_base: string, move: Move) => ours(move) || (!invoiceLayer(move) && touching.has(move.document));
}

/**
 * Discrepancies of the same client or contract that wait for the owner's correction outside the pair: while there are
 * any, a word on the pair is refused (its moves would stand beside unposted ones and could leave a negative rest).
 * `expected` — the moves as the documents give them now, before the word.
 */
export function waitingBesidePair(stored: readonly StoredMove[], expected: readonly Move[], pair: ReadonlySet<string>,
  scope: { clientId: string | null; contractId: string }) {
  const own = decisionFilter(stored, expected, pair);
  const check = checkRegister(stored, expected);
  const state = registerState(stored);
  const want = new Map(expected.map(move => [move.id, move]));
  const inScope = (move: Move) => move.contractId === scope.contractId || (scope.clientId !== null && move.clientId === scope.clientId);
  const bases = [...check.missing, ...check.changed, ...check.extra].filter(base => {
    const move = want.get(base) ?? state.get(base)?.current ?? null;
    const current = state.get(base)?.current ?? null;
    return [move, current].some(row => row !== null && inScope(row) && !own(base, row));
  });
  const negative = check.negative.filter(id => !pair.has(id) && stored.some(move => move.invoiceId === id && inScope(move)));
  return [...bases, ...negative];
}
