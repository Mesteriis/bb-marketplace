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

/** The bank's side of a receipt converted from the invoice's currency: the euros received and the fee kept, as they are. */
export type BankSide = { currency: "EUR"; netMinor: string; feeMinor: string };

/**
 * A receipt against a contract settled in another currency (spec 2026-12-08-fx-income-design.md §3.2): the bank converted
 * the client's money to EUR, so the register cannot take the euros. The owner says how much of the invoice's currency the
 * receipt covered; that is what pays the client's debt, whole — the bank's fee is the owner's cost in EUR and pays nothing
 * of it. The same currency: the receipt as before, nothing else asked.
 */
export function receiptTerms(input: { operation: { currency: string; minor: string }; currency: string; feeMinor: string; coveredMinor?: string }):
  { netMinor: string; feeMinor: string; bank?: BankSide } {
  const { operation, currency, feeMinor, coveredMinor } = input;
  if (operation.currency === currency) {
    if (coveredMinor !== undefined) throw new SettlementError("invalid", "Сумма в валюте счёта нужна только для поступления в другой валюте.");
    return { netMinor: operation.minor, feeMinor };
  }
  if (operation.currency !== "EUR") throw new SettlementError("invalid", "Валюта поступления отличается от валюты договора.");
  if (coveredMinor === undefined) throw new SettlementError("invalid", `Поступление в EUR по договору в ${currency}: укажите, сколько ${currency} оно покрыло.`);
  if (BigInt(feeMinor) < 0n) throw new SettlementError("invalid", "Комиссия не может быть отрицательной.");
  return { netMinor: coveredMinor, feeMinor: "0", bank: { currency: "EUR", netMinor: operation.minor, feeMinor } };
}

/** The bank's rate shown to the owner: EUR (received and the fee) for one unit covered, four places, half up. */
export function bankRate(bank: BankSide, coveredMinor: string) {
  const scaled = ((BigInt(bank.netMinor) + BigInt(bank.feeMinor)) * 100_000n / BigInt(coveredMinor) + 5n) / 10n;
  const digits = scaled.toString().padStart(5, "0");
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

/**
 * The bank's euros of a converted receipt split over what it covered (fx income, slice 3): each part — an invoice's share
 * or the advance, in the contract's currency — takes its proportion of the euros received and of the fee, half a cent up;
 * the last part takes what is left, so the parts add up to the bank's figures exactly.
 */
export function euroShares(bank: BankSide, coveredMinor: string, parts: readonly string[]) {
  const covered = BigInt(coveredMinor);
  const split = (total: bigint) => {
    let left = total;
    return parts.map((part, index) => {
      const share = index === parts.length - 1 ? left : (total * BigInt(part) * 2n + covered) / (2n * covered);
      left -= share;
      return share.toString();
    });
  };
  const net = split(BigInt(bank.netMinor));
  const fee = split(BigInt(bank.feeMinor));
  return parts.map((_, index) => ({ netMinor: net[index], feeMinor: fee[index] }));
}
