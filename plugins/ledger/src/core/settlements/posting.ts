// Posting: a document gives its register moves by a pure function. A move's id comes from its document, so posting
// again adds nothing; a cancellation is a reversing move with its own id and date, the original stays.

export const moveKinds = ["invoice", "void", "payment", "fee", "advance", "offset", "transfer"] as const;
export type MoveKind = typeof moveKinds[number];

/** The client's settlement dimensions: amounts of different currencies never add up. */
export type SettlementScope = { clientId: string; contractId: string; currency: string };

/** One register row. `minor` is signed: «+» the client owes more, «−» less. */
export type Move = SettlementScope & {
  id: string; date: string; kind: MoveKind; invoiceId: string | null; document: string; minor: string; reverses: string | null;
};

/** An issued invoice of any source; `voided` — its voiding document (manual invoices only). */
export type InvoiceDocument = SettlementScope & {
  kind: "invoice"; id: string; date: string; totalMinor: string; voided?: { id: string; on: string };
  /** Replaced by the invoice of a newer version of the same month: `voided` dates the replacement. */
  replacedBy?: string;
};
/** A receipt matched to one invoice by the bank reconciliation of earlier versions (`ledger_bank_payments`). */
export type LegacyPaymentDocument = SettlementScope & {
  kind: "legacy_payment"; account: string; operationId: string; invoiceId: string; date: string; netMinor: string; feeMinor: string;
  /** Linked after K1: the invoice took `allocatedMinor` (fee included), the rest became the client's advance. */
  terms?: { allocatedMinor: string; advanceMinor: string };
  unlinked?: { id: string; on: string };
};
/**
 * A receipt spread over invoices by the owner; what is left is the client's advance. The bank fee is part of what the
 * client paid and is taken from the first allocation (or the advance).
 */
export type PaymentDocument = SettlementScope & {
  kind: "payment"; id: string; account: string; operationId: string; date: string; feeMinor: string;
  allocations: { invoiceId: string; minor: string }[]; advanceMinor: string; unlinked?: { id: string; on: string };
};
/** An advance set off against an invoice of the same contract and currency. */
export type OffsetDocument = SettlementScope & { kind: "offset"; id: string; date: string; invoiceId: string; minor: string };
export type SettlementDocument = InvoiceDocument | LegacyPaymentDocument | PaymentDocument | OffsetDocument;

const key = (...parts: (string | number)[]) => JSON.stringify(parts);
const negate = (minor: string) => (-BigInt(minor)).toString();

function scopeOf(document: SettlementScope): SettlementScope {
  return { clientId: document.clientId, contractId: document.contractId, currency: document.currency };
}

function paymentMoves(document: PaymentDocument): Move[] {
  const scope = scopeOf(document);
  const base = { ...scope, date: document.date, document: document.id, reverses: null };
  const fee = BigInt(document.feeMinor);
  const result: Move[] = [];
  document.allocations.forEach((allocation, index) => {
    const minor = BigInt(allocation.minor) - (index === 0 ? fee : 0n);
    if (minor !== 0n) result.push({ ...base, id: key("payment", document.id, index), kind: "payment", invoiceId: allocation.invoiceId, minor: (-minor).toString() });
  });
  if (fee !== 0n) result.push({ ...base, id: key("fee", document.id), kind: "fee", invoiceId: document.allocations[0]?.invoiceId ?? null, minor: (-fee).toString() });
  const advance = BigInt(document.advanceMinor) - (document.allocations.length ? 0n : fee);
  if (advance !== 0n) result.push({ ...base, id: key("advance", document.id), kind: "advance", invoiceId: null, minor: (-advance).toString() });
  return withUnlink(result, document.unlinked);
}

/** An unlinked payment: every move of it reversed on the unlink's date, the originals stay. */
function withUnlink(moves: Move[], unlinked: { id: string; on: string } | undefined): Move[] {
  if (!unlinked) return moves;
  const { id, on } = unlinked;
  return [...moves, ...moves.map(move => ({ ...move, id: key(...JSON.parse(move.id) as (string | number)[], "storno"), date: on,
    document: id, minor: negate(move.minor), reverses: move.id }))];
}

/** The moves of a document, in a fixed order. Zero amounts give no move. */
export function postingsOf(document: SettlementDocument): Move[] {
  const scope = scopeOf(document);
  switch (document.kind) {
    case "invoice": {
      const issued: Move = { id: key("invoice", document.id), ...scope, date: document.date, kind: "invoice", invoiceId: document.id,
        document: document.id, minor: document.totalMinor, reverses: null };
      if (!document.voided) return [issued];
      return [issued, { ...issued, id: key("void", document.id), date: document.voided.on, kind: "void", document: document.voided.id,
        minor: negate(document.totalMinor), reverses: issued.id }];
    }
    case "legacy_payment": {
      const base = { ...scope, date: document.date, invoiceId: document.invoiceId, document: key("bank", document.account, document.operationId),
        reverses: null };
      const fee = BigInt(document.feeMinor);
      const toInvoice = document.terms ? BigInt(document.terms.allocatedMinor) - fee : BigInt(document.netMinor);
      const advance = document.terms ? BigInt(document.terms.advanceMinor) : 0n;
      return withUnlink([
        ...toInvoice ? [{ ...base, id: key("payment", document.account, document.operationId), kind: "payment" as const,
          minor: (-toInvoice).toString() }] : [],
        ...fee ? [{ ...base, id: key("fee", document.account, document.operationId), kind: "fee" as const, minor: (-fee).toString() }] : [],
        ...advance ? [{ ...base, id: key("advance", document.account, document.operationId), kind: "advance" as const, invoiceId: null,
          minor: (-advance).toString() }] : [],
      ], document.unlinked);
    }
    case "payment":
      return paymentMoves(document);
    case "offset": {
      const base = { ...scope, date: document.date, kind: "offset" as const, document: document.id, reverses: null };
      return [
        { ...base, id: key("offset", document.id, "advance"), invoiceId: null, minor: document.minor },
        { ...base, id: key("offset", document.id, "invoice"), invoiceId: document.invoiceId, minor: negate(document.minor) },
      ];
    }
  }
}

/**
 * The register's moves of all documents. What was paid, charged as a fee or set off on an invoice replaced by a newer
 * one moves to the invoice in force: a pair of `transfer` moves, dated the later of the move and the replacement.
 */
export function movesOf(documents: readonly SettlementDocument[]): Move[] {
  const moves = documents.flatMap(postingsOf);
  const replaced = new Map<string, { by: string; on: string }>();
  for (const document of documents) {
    if (document.kind === "invoice" && document.replacedBy && document.voided) replaced.set(document.id, { by: document.replacedBy, on: document.voided.on });
  }
  if (!replaced.size) return moves;
  const actingOf = (id: string) => {
    let current = id;
    let on = "";
    for (let step = 0; replaced.has(current) && step < 100; step++) {
      const next = replaced.get(current)!;
      on = next.on > on ? next.on : on;
      current = next.by;
    }
    return { id: current, on };
  };
  const transfers: Move[] = [];
  for (const move of moves) {
    if (move.invoiceId === null || !replaced.has(move.invoiceId) || move.kind === "invoice" || move.kind === "void") continue;
    const acting = actingOf(move.invoiceId);
    const date = acting.on > move.date ? acting.on : move.date;
    const base = JSON.parse(move.id) as (string | number)[];
    transfers.push(
      { ...move, id: key(...base, "transfer", "from"), date, kind: "transfer", minor: negate(move.minor), reverses: null },
      { ...move, id: key(...base, "transfer", "to"), date, kind: "transfer", invoiceId: acting.id, minor: move.minor, reverses: null },
    );
  }
  return [...moves, ...transfers];
}
