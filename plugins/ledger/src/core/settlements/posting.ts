// Posting: documents give the register's moves by a pure function. Invoices post on their own; payments and advance
// offsets are distributed in one pass (`movesOf`), in date order: each share goes to the invoice in force for the one the
// owner named (a replaced invoice hands over to its replacement), never above that invoice's rest; what an invoice does
// not take is the advance of the contract the share now belongs to. A payment follows its invoice: when the invoice
// moves to another contract or client, so does the payment's share. A move's id comes from its document and target, so
// posting again adds nothing; how the register catches up with a changed distribution is `corrections.ts`.

export const moveKinds = ["invoice", "void", "payment", "fee", "advance", "offset", "rectification"] as const;
export type MoveKind = typeof moveKinds[number];

/** The client's settlement dimensions: amounts of different currencies never add up. */
export type SettlementScope = { clientId: string; contractId: string; currency: string };

/** One register row. `minor` is signed: «+» the client owes more, «−» less. */
export type Move = SettlementScope & {
  id: string; date: string; kind: MoveKind; invoiceId: string | null; document: string; minor: string; reverses: string | null;
};

/**
 * An issued invoice of any source. `scope: null` — no contract claims it (carried over from an unclaimed archive): it
 * posts nothing and payments to it are «без договора». `voided` — its voiding document, or the replacement's issue.
 */
export type InvoiceDocument = {
  kind: "invoice"; id: string; scope: SettlementScope | null; date: string; totalMinor: string; voided?: { id: string; on: string };
  /** Replaced by the invoice of a newer version of the same month (or by the Ledger invoice it duplicates). */
  replacedBy?: string;
  /** Waits for the owner (a conflict of numbers): posts nothing; its payments go to `replacedBy`, the invoice acting now. */
  held?: true;
  /** Rectifying invoices on a part of the sum (K1c): each lowers the debt on its date by its signed sum. */
  corrections?: { id: string; on: string; minor: string }[];
};
/** A receipt matched to one invoice by the earlier bank reconciliation (`ledger_bank_payments`). */
export type LegacyPaymentDocument = {
  kind: "legacy_payment"; account: string; operationId: string; invoiceId: string; date: string; netMinor: string; feeMinor: string;
  /** Linked after K1: the invoice took `allocatedMinor` (fee included), the rest became the client's advance. */
  terms?: { allocatedMinor: string; advanceMinor: string };
  unlinked?: { id: string; on: string };
};
/** A receipt spread over invoices by the owner (the fee inside the first share); what is left is the advance. */
export type PaymentDocument = SettlementScope & {
  kind: "payment"; id: string; account: string; operationId: string; date: string; feeMinor: string;
  allocations: { invoiceId: string; minor: string }[]; advanceMinor: string; unlinked?: { id: string; on: string };
};
/** An advance set off against an invoice of the same contract and currency. */
export type OffsetDocument = SettlementScope & { kind: "offset"; id: string; date: string; invoiceId: string; minor: string };
export type SettlementDocument = InvoiceDocument | LegacyPaymentDocument | PaymentDocument | OffsetDocument;

const key = (...parts: (string | number)[]) => JSON.stringify(parts);
const negate = (minor: string) => (-BigInt(minor)).toString();
const scopeKey = (scope: SettlementScope) => JSON.stringify([scope.clientId, scope.contractId, scope.currency]);
const sameScope = (a: SettlementScope, b: SettlementScope) => scopeKey(a) === scopeKey(b);
const later = (a: string, b: string) => a > b ? a : b;

/** The moves of an invoice: its amount on its date and, voided or replaced, the reversal on that date. */
export function invoiceMoves(document: InvoiceDocument): Move[] {
  if (!document.scope || document.held) return [];
  const issued: Move = { id: key("invoice", document.id), ...document.scope, date: document.date, kind: "invoice", invoiceId: document.id,
    document: document.id, minor: document.totalMinor, reverses: null };
  const corrections = (document.corrections ?? []).map((row): Move => ({ ...issued, id: key("rectification", document.id, row.id), date: row.on,
    kind: "rectification", document: row.id, minor: row.minor, reverses: null }));
  if (!document.voided) return [issued, ...corrections];
  // A void takes back what is left of the invoice after its corrections.
  return [issued, ...corrections, { ...issued, id: key("void", document.id), date: document.voided.on, kind: "void", document: document.voided.id,
    minor: negate(correctedTotal(document)), reverses: issued.id }];
}

/** An invoice's total after its rectifying invoices. */
export const correctedTotal = (document: Pick<InvoiceDocument, "totalMinor" | "corrections">) =>
  (BigInt(document.totalMinor) + (document.corrections ?? []).reduce((sum, row) => sum + BigInt(row.minor), 0n)).toString();

/** A receipt as the distribution sees it: shares to named invoices, the advance asked for, the fee. */
type Receipt = {
  document: string; date: string; own: SettlementScope | null; shares: { invoiceId: string; minor: bigint }[]; advance: bigint; fee: bigint;
  /** The id of a move: role, share index, the invoice in force when it is not the one named, the contract of an advance elsewhere. */
  id(role: "payment" | "fee" | "advance", share: number | null, target: string | null, contract: string | null): string;
};

function receiptOf(document: SettlementDocument): Receipt | null {
  if (document.kind === "payment" && !document.unlinked) {
    const shares = document.allocations.map(row => ({ invoiceId: row.invoiceId, minor: BigInt(row.minor) }));
    return { document: document.id, date: document.date, own: { clientId: document.clientId, contractId: document.contractId, currency: document.currency },
      shares, advance: BigInt(document.advanceMinor), fee: BigInt(document.feeMinor),
      id: (role, share, target, contract) => key(role, document.id, ...role === "payment" ? [share ?? 0] : role === "fee" && share !== null && share > 0 ? [share] : [],
        ...target ? ["to", target] : [], ...contract ? ["to", contract] : []) };
  }
  if (document.kind === "legacy_payment" && !document.unlinked) {
    const covered = BigInt(document.netMinor) + BigInt(document.feeMinor);
    const share = document.terms ? BigInt(document.terms.allocatedMinor) : covered;
    return { document: key("bank", document.account, document.operationId), date: document.date, own: null,
      shares: [{ invoiceId: document.invoiceId, minor: share }], advance: covered - share, fee: BigInt(document.feeMinor),
      id: (role, _share, target, contract) => key(role, document.account, document.operationId, ...target ? ["to", target] : [],
        ...contract ? ["to", contract] : []) };
  }
  return null;
}

/**
 * Every move of the register as the documents give them now, and the receipts («без договора») a share of which went to
 * an invoice no contract claims. No invoice's rest goes below zero: a share above the rest is the advance.
 */
export function movesOf(documents: readonly SettlementDocument[]) {
  const invoices = new Map(documents.filter((row): row is InvoiceDocument => row.kind === "invoice").map(row => [row.id, row]));
  const moves: Move[] = [...invoices.values()].flatMap(invoiceMoves);
  const rest = new Map([...invoices.values()].map(row => [row.id, row.scope && !row.voided && !row.held ? BigInt(correctedTotal(row)) : 0n]));
  const pools = new Map<string, bigint>();
  const unassigned: string[] = [];
  /** The invoice in force for one the owner named and when it took over; `invoice: null` — voided without a replacement. */
  function acting(id: string) {
    let current = invoices.get(id);
    let date = "";
    for (let step = 0; current?.replacedBy && step < 100; step++) {
      date = later(current.voided?.on ?? "", date);
      current = invoices.get(current.replacedBy);
    }
    return { invoice: current && !(current.voided && !current.replacedBy) ? current : null, named: invoices.get(id), date };
  }

  // The owner's explicit word comes first: a share or an offset naming the invoice in force is reserved on it, so a
  // share handed over from a replaced invoice takes only what explicit ones leave, whatever the dates. Explicit words
  // above the invoice's amount are a conflict (`overbooked`): posting waits for the owner's correction.
  const reserved = new Map<string, bigint>();
  const explicit = (named: string) => {
    const { invoice } = acting(named);
    return invoice && invoice.id === named ? invoice : null;
  };
  for (const document of documents) {
    const receipt = receiptOf(document);
    const words = receipt ? receipt.shares.map(share => ({ invoiceId: share.invoiceId, minor: share.minor }))
      : document.kind === "offset" ? [{ invoiceId: document.invoiceId, minor: BigInt(document.minor) }] : [];
    for (const word of words) {
      const invoice = explicit(word.invoiceId);
      if (invoice) reserved.set(invoice.id, (reserved.get(invoice.id) ?? 0n) + word.minor);
    }
  }
  // Against the amount issued: what a rectifying invoice took off later is handed to the advance by the usual rule.
  const issuedAmount = (id: string) => {
    const invoice = invoices.get(id);
    return invoice?.scope && !invoice.voided && !invoice.held ? BigInt(invoice.totalMinor) : 0n;
  };
  const overbooked = [...reserved].filter(([id, minor]) => minor > issuedAmount(id)).map(([id]) => id).sort();
  const release = (id: string, minor: bigint) => reserved.set(id, (reserved.get(id) ?? 0n) - minor);
  /** What a share may take: an explicit one the rest; one handed over the rest less what explicit ones still reserve. */
  const room = (invoiceId: string, isExplicit: boolean) => {
    const available = rest.get(invoiceId) ?? 0n;
    if (isExplicit) return available;
    const kept = reserved.get(invoiceId) ?? 0n;
    return available > kept ? available - (kept > 0n ? kept : 0n) : 0n;
  };

  type Event = { rank: number; date: string; document: string; receipt: Receipt | null; offset: OffsetDocument | null };
  const events = documents.flatMap((document): Event[] => {
    const receipt = receiptOf(document);
    if (receipt) return [{ rank: 0, date: receipt.date, document: receipt.document, receipt, offset: null }];
    if (document.kind === "offset") return [{ rank: 1, date: document.date, document: document.id, receipt: null, offset: document }];
    return [];
  }).sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank || a.document.localeCompare(b.document));

  for (const event of events) {
    if (event.offset) {
      const offset = event.offset;
      const { invoice } = acting(offset.invoiceId);
      const isExplicit = invoice?.id === offset.invoiceId;
      if (isExplicit) release(invoice.id, BigInt(offset.minor));
      if (!invoice?.scope || !sameScope(invoice.scope, offset)) continue;
      const pool = pools.get(scopeKey(offset)) ?? 0n;
      const available = room(invoice.id, isExplicit);
      const given = [BigInt(offset.minor), available, pool].reduce((low, value) => value < low ? value : low);
      if (given <= 0n) continue;
      rest.set(invoice.id, (rest.get(invoice.id) ?? 0n) - given);
      pools.set(scopeKey(offset), pool - given);
      const target = invoice.id === offset.invoiceId ? [] : ["to", invoice.id];
      const base = { ...invoice.scope, date: offset.date, kind: "offset" as const, document: offset.id, reverses: null };
      moves.push({ ...base, id: key("offset", offset.id, "advance", ...target), invoiceId: null, minor: given.toString() },
        { ...base, id: key("offset", offset.id, "invoice", ...target), invoiceId: invoice.id, minor: (-given).toString() });
      continue;
    }
    const receipt = event.receipt!;
    const advances = new Map<string, { scope: SettlementScope; minor: bigint; date: string }>();
    const toAdvance = (scope: SettlementScope, minor: bigint, date: string) => {
      if (minor <= 0n) return;
      const entry = advances.get(scopeKey(scope)) ?? { scope, minor: 0n, date };
      entry.minor += minor;
      entry.date = later(date, entry.date);
      advances.set(scopeKey(scope), entry);
    };
    let fee = receipt.fee;
    let lost = false;
    // A receipt without its own contract (the earlier reconciliation) keeps its advance where its invoice is now.
    let home = receipt.own;
    receipt.shares.forEach((share, index) => {
      const { invoice, named, date: replaced } = acting(share.invoiceId);
      // An invoice no contract claims takes its payments out of every balance: «без договора».
      const scope = invoice ? invoice.scope : named ? named.scope : receipt.own;
      if (!scope) {
        lost = true;
        return;
      }
      home ??= scope;
      const date = later(replaced, receipt.date);
      const isExplicit = invoice?.id === share.invoiceId;
      if (isExplicit) release(invoice.id, share.minor);
      // A payment never pays an invoice in another currency: such a share stays the receipt's advance.
      const foreign = !!invoice?.scope && !!receipt.own && invoice.scope.currency !== receipt.own.currency;
      if (foreign) {
        toAdvance(receipt.own!, share.minor, receipt.date);
        return;
      }
      const available = invoice?.scope ? room(invoice.id, isExplicit) : 0n;
      const given = share.minor < available ? share.minor : available;
      if (invoice && given > 0n) {
        rest.set(invoice.id, (rest.get(invoice.id) ?? 0n) - given);
        const target = invoice.id === share.invoiceId ? null : invoice.id;
        const feeHere = fee <= given ? fee : 0n;
        fee -= feeHere;
        const base = { ...invoice.scope!, date, invoiceId: invoice.id, document: receipt.document, reverses: null };
        if (given > feeHere) moves.push({ ...base, id: receipt.id("payment", index, target, null), kind: "payment", minor: (feeHere - given).toString() });
        if (feeHere > 0n) moves.push({ ...base, id: receipt.id("fee", index, target, null), kind: "fee", minor: (-feeHere).toString() });
      }
      toAdvance(scope, share.minor - given, date);
    });
    if (home) toAdvance(home, receipt.advance, receipt.date);
    else if (receipt.advance > 0n) lost = true;
    if (lost) unassigned.push(receipt.document);
    for (const { scope, minor, date } of advances.values()) {
      // The fee no share could carry rides with the first advance.
      const feeHere = fee <= minor ? fee : 0n;
      fee -= feeHere;
      const elsewhere = home && !sameScope(scope, home) ? scope.contractId : null;
      const base = { ...scope, date, invoiceId: null, document: receipt.document, reverses: null };
      if (minor > feeHere) moves.push({ ...base, id: receipt.id("advance", null, null, elsewhere), kind: "advance", minor: (feeHere - minor).toString() });
      if (feeHere > 0n) moves.push({ ...base, id: receipt.id("fee", null, null, elsewhere), kind: "fee", minor: (-feeHere).toString() });
      pools.set(scopeKey(scope), (pools.get(scopeKey(scope)) ?? 0n) + minor - feeHere);
    }
  }
  return { moves, unassigned, overbooked };
}

/** Unlinked payments: their moves are reversed on the unlink's date by the unlink document; the originals stay. */
export function retiredDocuments(documents: readonly SettlementDocument[]) {
  const retired = new Map<string, { id: string; on: string }>();
  for (const document of documents) {
    if (document.kind === "payment" && document.unlinked) retired.set(document.id, document.unlinked);
    if (document.kind === "legacy_payment" && document.unlinked) retired.set(key("bank", document.account, document.operationId), document.unlinked);
  }
  return retired;
}
