// Totals of the settlements register: pure functions over moves. Currencies are separate rows, never converted.
import type { Move, SettlementScope } from "./posting.ts";

const scopeKey = (row: SettlementScope) => JSON.stringify([row.clientId, row.contractId, row.currency]);
const compareScope = (a: SettlementScope, b: SettlementScope) =>
  a.clientId.localeCompare(b.clientId) || a.contractId.localeCompare(b.contractId) || a.currency.localeCompare(b.currency);
const sameScope = (move: SettlementScope, scope: SettlementScope) =>
  move.clientId === scope.clientId && move.contractId === scope.contractId && move.currency === scope.currency;

/** What each client owes by contract and currency; a negative rest is the client's advance. */
export function balancesOf(moves: readonly Move[]): (SettlementScope & { minor: string })[] {
  const totals = new Map<string, { scope: SettlementScope; minor: bigint }>();
  for (const move of moves) {
    const id = scopeKey(move);
    const entry = totals.get(id) ?? { scope: { clientId: move.clientId, contractId: move.contractId, currency: move.currency }, minor: 0n };
    entry.minor += BigInt(move.minor);
    totals.set(id, entry);
  }
  return [...totals.values()].sort((a, b) => compareScope(a.scope, b.scope)).map(({ scope, minor }) => ({ ...scope, minor: minor.toString() }));
}

/** The rest of one invoice: its amount less what was paid, set off or voided. */
export function invoiceRestOf(moves: readonly Move[], invoiceId: string) {
  let rest = 0n;
  for (const move of moves) if (move.invoiceId === invoiceId) rest += BigInt(move.minor);
  return rest;
}

/** The advance free to set off: the minus of the moves bound to no invoice. */
export function advanceOf(moves: readonly Move[], scope: SettlementScope) {
  let rest = 0n;
  for (const move of moves) if (move.invoiceId === null && sameScope(move, scope)) rest += BigInt(move.minor);
  return -rest;
}

export type Turnover = SettlementScope & {
  openingMinor: string; chargedMinor: string; paidMinor: string; advanceMinor: string; offsetMinor: string; closingMinor: string;
};

/**
 * Turnover of a period (dates inclusive): the rest before it, invoices less voids, payments with bank fees, advances
 * received and advances set off (by the invoice side), and the rest at its end.
 */
export function turnoverOf(moves: readonly Move[], from: string, through: string): Turnover[] {
  const rows = new Map<string, { scope: SettlementScope; opening: bigint; charged: bigint; paid: bigint; advance: bigint; offset: bigint }>();
  for (const move of moves) {
    if (move.date > through) continue;
    const id = scopeKey(move);
    const row = rows.get(id) ?? { scope: { clientId: move.clientId, contractId: move.contractId, currency: move.currency },
      opening: 0n, charged: 0n, paid: 0n, advance: 0n, offset: 0n };
    rows.set(id, row);
    const minor = BigInt(move.minor);
    if (move.date < from) {
      row.opening += minor;
      continue;
    }
    if (move.kind === "invoice" || move.kind === "void") row.charged += minor;
    else if (move.kind === "payment" || move.kind === "fee") row.paid -= minor;
    else if (move.kind === "advance") row.advance -= minor;
    else if (move.invoiceId !== null) row.offset -= minor;
  }
  return [...rows.values()].sort((a, b) => compareScope(a.scope, b.scope)).map(row => ({
    ...row.scope, openingMinor: row.opening.toString(), chargedMinor: row.charged.toString(), paidMinor: row.paid.toString(),
    advanceMinor: row.advance.toString(), offsetMinor: row.offset.toString(),
    closingMinor: (row.opening + row.charged - row.paid - row.advance).toString(),
  }));
}

const fields = ["clientId", "contractId", "currency", "date", "kind", "invoiceId", "document", "minor", "reverses"] as const;

/** The integrity guard: the stored register against the moves the documents give now. It reports, it never repairs. */
export function reconcileRegister(stored: readonly Move[], expected: readonly Move[]) {
  const want = new Map(expected.map(move => [move.id, move]));
  const have = new Map(stored.map(move => [move.id, move]));
  const missing = [...want.keys()].filter(id => !have.has(id));
  const extra = [...have.keys()].filter(id => !want.has(id));
  const changed = [...have].filter(([id, move]) => {
    const target = want.get(id);
    return target !== undefined && fields.some(field => move[field] !== target[field]);
  }).map(([id]) => id);
  return { ok: !missing.length && !extra.length && !changed.length, missing, extra, changed };
}
