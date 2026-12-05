// A receipt spread over a client's open invoices: the owner's allocation, or a proposal «по старшим счетам». What the
// invoices do not take is the client's advance, never a refusal.

/** Invoice numbers in their natural order (2 before 10); one collator, not one per comparison. */
const byNumber = new Intl.Collator("ru", { numeric: true }).compare;

export class SettlementError extends Error {
  readonly code: "invalid" | "conflict" | "not_found";

  constructor(code: SettlementError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type OpenInvoice = { invoiceId: string; date: string; number: string; restMinor: string };
export type Allocation = { invoiceId: string; minor: string };

const oldestFirst = (a: OpenInvoice, b: OpenInvoice) =>
  a.date.localeCompare(b.date) || byNumber(a.number, b.number) || a.invoiceId.localeCompare(b.invoiceId);

/** The oldest invoices first, each up to its rest; the remainder is the advance. */
export function proposeAllocation(open: readonly OpenInvoice[], total: bigint) {
  let left = total;
  const allocations: Allocation[] = [];
  for (const invoice of [...open].sort(oldestFirst)) {
    const rest = BigInt(invoice.restMinor);
    if (left <= 0n) break;
    if (rest <= 0n) continue;
    const minor = rest < left ? rest : left;
    allocations.push({ invoiceId: invoice.invoiceId, minor: minor.toString() });
    left -= minor;
  }
  return { allocations, advanceMinor: left.toString() };
}

/**
 * Checks the owner's allocation of a receipt (`netMinor` received plus `feeMinor` kept by the bank): each invoice once,
 * open, not above its rest; together not above the receipt. The fee comes out of the first allocation.
 */
export function planPayment(input: { netMinor: string; feeMinor: string; open: readonly OpenInvoice[]; allocations: readonly Allocation[] }) {
  const net = BigInt(input.netMinor);
  const fee = BigInt(input.feeMinor);
  if (net <= 0n) throw new SettlementError("invalid", "Со счётом можно связать только поступление.");
  if (fee < 0n) throw new SettlementError("invalid", "Комиссия не может быть отрицательной.");
  const open = new Map(input.open.map(row => [row.invoiceId, BigInt(row.restMinor)]));
  const seen = new Set<string>();
  let allocated = 0n;
  for (const allocation of input.allocations) {
    const minor = BigInt(allocation.minor);
    const rest = open.get(allocation.invoiceId);
    if (rest === undefined || rest <= 0n) throw new SettlementError("invalid", "Счёт для распределения не открыт у этого договора.");
    if (seen.has(allocation.invoiceId)) throw new SettlementError("invalid", "Счёт указан в распределении дважды.");
    if (minor <= 0n || minor > rest) throw new SettlementError("invalid", "Сумма на счёт должна быть больше нуля и не больше его остатка.");
    seen.add(allocation.invoiceId);
    allocated += minor;
  }
  const total = net + fee;
  if (allocated > total) throw new SettlementError("invalid", "Распределено больше, чем поступило.");
  const first = input.allocations[0];
  if (first ? BigInt(first.minor) < fee : total - allocated < fee) {
    throw new SettlementError("invalid", "Комиссия больше суммы на первый счёт.");
  }
  return { allocations: input.allocations.map(row => ({ invoiceId: row.invoiceId, minor: BigInt(row.minor).toString() })),
    advanceMinor: (total - allocated).toString() };
}
