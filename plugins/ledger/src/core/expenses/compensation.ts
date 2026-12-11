import { z } from "zod";

const id = z.string().min(1).max(256);
const period = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);

/** An operation of an imported bank statement. */
export const bankLink = z.strictObject({ account: id, operationId: id });
/** The month calculation of a contract: the invoice to the client. */
export const invoiceLink = z.strictObject({ contractId: id, month: period });

const noneMark = z.strictObject({ state: z.literal("none") });
const dueMark = z.strictObject({ state: z.literal("due"), clientId: id });
const settledFields = {
  clientId: id, settledOn: z.iso.date(), invoice: invoiceLink.optional(), receipt: bankLink.optional(),
};

/**
 * How the client reimbursed an expense (small slice 19), chosen by the owner every time: «в составе счёта клиенту» or
 * «отдельным платежом». It is not stored apart: a settled mark with `invoice` is «в счёте», one without is «отдельным
 * платежом» — the meaning earlier marks already have, so they read as before and an earlier build reads the new ones.
 */
export const compensationWay = z.enum(["invoice", "separate"]);
export type CompensationWay = z.infer<typeof compensationWay>;
export const wayMissingMessage = "Выберите, как возмещена трата: «В составе счёта клиенту» или «Отдельным платежом».";

/** What the owner sets. «В счёте» is never stored: it follows from a confirmed calculation. */
export const storedCompensation = z.discriminatedUnion("state", [
  noneMark, dueMark, z.strictObject({ state: z.literal("settled"), ...settledFields }),
]);

/** The compensation mark as shown: the stored mark with the calculation and the bank reconciliation applied. */
export const compensationMark = z.discriminatedUnion("state", [
  noneMark, dueMark,
  z.strictObject({ state: z.literal("invoiced"), clientId: id, invoice: invoiceLink }),
  z.strictObject({ state: z.literal("settled"), ...settledFields, automatic: z.boolean() }),
]);

export type BankLink = z.infer<typeof bankLink>;
export type InvoiceLink = z.infer<typeof invoiceLink>;
export type StoredCompensation = z.infer<typeof storedCompensation>;
export type CompensationMark = z.infer<typeof compensationMark>;
/** A confirmed calculation that includes the expense, and the day its invoice was paid in full, if it was. */
export type CompensationClaim = { invoice: InvoiceLink; clientId: string; paidOn: string | null };

export class CompensationError extends Error {}

function refuse(message: string): never {
  throw new CompensationError(message);
}

const lockedMessage = "Трата вошла в расчёт месяца: отметку не вернуть.";

export function effectiveCompensation(stored: StoredCompensation, claim: CompensationClaim | null): CompensationMark {
  if (stored.state === "settled") {
    const invoice = stored.invoice ?? claim?.invoice;
    return { ...stored, ...invoice ? { invoice } : {}, automatic: false };
  }
  if (!claim) return stored;
  const clientId = stored.state === "due" ? stored.clientId : claim.clientId;
  return claim.paidOn
    ? { state: "settled", clientId, settledOn: claim.paidOn, invoice: claim.invoice, automatic: true }
    : { state: "invoiced", clientId, invoice: claim.invoice };
}

/** «К компенсации»: the client who reimburses is the only requirement. */
export function requestCompensation(current: CompensationMark, clientId: string): StoredCompensation {
  if (current.state === "invoiced") refuse(lockedMessage);
  if (current.state === "settled") refuse("Трата уже компенсирована.");
  return { state: "due", clientId: id.parse(clientId) };
}

export function withdrawCompensation(current: CompensationMark): StoredCompensation {
  if (current.state !== "due") refuse(current.state === "none" ? "Трата не отмечена к компенсации." : lockedMessage);
  return { state: "none" };
}

/**
 * «Компенсировано» by the owner, on a day, in the way the owner names: in an invoice to the client (which one), or by a
 * separate payment (with an optional incoming operation). No way — no mark.
 */
export function settleCompensation(current: CompensationMark, input: {
  way: CompensationWay; on: string; invoice?: InvoiceLink; receipt?: BankLink;
}): StoredCompensation {
  if (current.state === "none") refuse("Сначала отметьте трату к компенсации.");
  if (current.state === "settled") refuse("Трата уже компенсирована.");
  if (!compensationWay.safeParse(input.way).success) refuse(wayMissingMessage);
  const held = current.state === "invoiced" ? current.invoice : undefined;
  if (input.way === "separate") {
    if (input.invoice) refuse("Отдельным платежом — без счёта клиенту.");
    if (held) refuse(`Трата вошла в счёт за ${held.month.slice(5, 7)}.${held.month.slice(0, 4)}: возмещение — в составе счёта.`);
  } else {
    if (input.receipt) refuse("Входящая операция банка указывается только для возмещения отдельным платежом.");
    if (!input.invoice && !held) refuse("Выберите счёт клиенту, в составе которого возмещена трата.");
    // Review of small slice 19: the invoice that holds the expense is the one it is reimbursed in — never another.
    if (held && input.invoice && (input.invoice.contractId !== held.contractId || input.invoice.month !== held.month)) {
      refuse(`Трата вошла в счёт за ${held.month.slice(5, 7)}.${held.month.slice(0, 4)}: возмещение — в составе этого счёта.`);
    }
  }
  const invoice = input.invoice ?? held;
  return storedCompensation.parse({
    state: "settled", clientId: current.clientId, settledOn: input.on,
    ...invoice ? { invoice } : {}, ...input.receipt ? { receipt: input.receipt } : {},
  });
}

/** «Вернуть»: one step back, while no confirmed calculation holds the mark. */
export function revertCompensation(current: CompensationMark): StoredCompensation {
  switch (current.state) {
    case "settled":
      if (current.automatic) refuse("Компенсация подтверждена оплатой счёта по сверке.");
      return { state: "due", clientId: current.clientId };
    case "due": return { state: "none" };
    case "invoiced": return refuse(lockedMessage);
    case "none": return refuse("Трата не отмечена к компенсации.");
  }
}

type Totals = { clientId: string; currency: string; dueMinor: string; settledMinor: string };

/** Per client and currency: still to reimburse (marked or invoiced) and reimbursed in the year. Currencies never add up. */
export function compensationTotals(items: readonly { minor: string; currency: string; compensation: CompensationMark }[], year: number): Totals[] {
  const sums = new Map<string, { clientId: string; currency: string; due: bigint; settled: bigint }>();
  for (const { minor, currency, compensation } of items) {
    if (compensation.state === "none") continue;
    const settled = compensation.state === "settled";
    if (settled && compensation.settledOn.slice(0, 4) !== String(year)) continue;
    const key = JSON.stringify([compensation.clientId, currency]);
    const total = sums.get(key) ?? { clientId: compensation.clientId, currency, due: 0n, settled: 0n };
    if (settled) total.settled += BigInt(minor);
    else total.due += BigInt(minor);
    sums.set(key, total);
  }
  return [...sums.values()]
    .sort((a, b) => a.clientId.localeCompare(b.clientId) || a.currency.localeCompare(b.currency))
    .map(({ clientId, currency, due, settled }) => ({ clientId, currency, dueMinor: due.toString(), settledMinor: settled.toString() }));
}

/** What a month close offers: the client's expenses marked «к компенсации» dated up to the month's end. */
export function closeCandidates<T extends { id: string; date: string; compensation: CompensationMark }>(
  items: readonly T[], clientId: string, month: string,
): T[] {
  const end = `${period.parse(month)}-31`;
  return items.filter(row => row.compensation.state === "due" && row.compensation.clientId === clientId && row.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}
