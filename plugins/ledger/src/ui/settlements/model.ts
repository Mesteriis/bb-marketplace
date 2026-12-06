// What «Документы и взаиморасчёты» shows, from plain data: invoice states, move names, balances and the register check.
import type { InvoiceView } from "../../core/invoices/model.ts";
import type { MoveKind } from "../../core/settlements/posting.ts";
import { overpaidByContract, overpaidContractNote, type OverpaidReceipt } from "../../core/settlements/overpaid.ts";
import { amount } from "../kit/money.ts";
import type { MetricItem } from "../kit/metrics.tsx";

export type SettlementMove = { id: string; date: string; kind: MoveKind; invoiceId: string | null; document: string; minor: string;
  currency: string; reverses: string | null };
export type ClientBalance = { currency: string; minor: string; advanceMinor: string };
export type RegisterCheck = { ok: boolean; missing: string[]; extra: string[]; changed: string[]; negative?: string[]; doubleLinked?: string[]; unassigned: string[];
  withoutVat?: string[]; unassignedPayments?: string[]; advanceWithVat?: string[]; overpaidIncome?: OverpaidReceipt[]; duplicates?: string[]; conflicts?: NumberConflict[]; moves: number };
/** Two different invoices with one number and year: a carried-over one and one issued in Ledger. */
export type NumberConflict = { contractId: string; year: number; number: string; choice: "ledger" | "imported" | "both" | null;
  ledger: { id: string; currency: string; totalMinor: string }; imported: { id: string; currency: string; totalMinor: string } };

/** «два разных счёта с номером 6 за 2026 год: выпущенный в Ledger 1 200,00 € и перенесённый 400,00 €». */
export function conflictText(row: NumberConflict) {
  return `два разных счёта с номером ${row.number} за ${row.year} год: выпущенный в Ledger ${amount(row.ledger.totalMinor, row.ledger.currency)}`
    + ` и перенесённый ${amount(row.imported.totalMinor, row.imported.currency)}`;
}

const sources: Record<InvoiceView["source"], string> = { issued: "Расчёт месяца", imported: "MacTower", manual: "Ручной" };
const kinds: Record<MoveKind, string> = {
  invoice: "Счёт выпущен", void: "Аннулирование", rectification: "Исправительный счёт", payment: "Оплата", fee: "Комиссия банка", advance: "Аванс", offset: "Зачёт аванса",
};

export const sourceLabel = (invoice: InvoiceView) => sources[invoice.source];

/** The number as the owner reads it: the series number (`ACME/2026/7`, made by the server), the bare number of an
 * invoice without a series, «будет присвоен при выпуске» for a draft. */
export const invoiceNumberText = (invoice: Pick<InvoiceView, "state" | "number" | "reference" | "outOfSeries">) =>
  invoice.state === "draft" ? "будет присвоен при выпуске" : invoice.outOfSeries ? `${invoice.number} · вне серии` : invoice.reference ?? invoice.number;

/** «Оплачен», «Частично», «Не оплачен», «Черновик», «Аннулирован» — by the invoice's rest in the register. */
export function invoiceState(invoice: InvoiceView, rest: string | null) {
  if (invoice.state === "draft") return "Черновик";
  if (invoice.state === "void") return "Аннулирован";
  if (rest === null) return "Не проведён";
  if (BigInt(rest) <= 0n) return "Оплачен";
  return BigInt(rest) < BigInt(invoice.totalMinor) ? "Частично" : "Не оплачен";
}

/** A move's name; a reversing move says what it reverses. */
export function moveLabel(move: Pick<SettlementMove, "kind" | "reverses">) {
  return move.reverses && move.kind !== "void" ? `Сторно: ${kinds[move.kind].toLowerCase()}` : kinds[move.kind];
}

/** One figure per currency: what the client owes, or the advance when the rest is negative. */
export function balanceItems(balances: readonly ClientBalance[]): MetricItem[] {
  if (!balances.length) return [{ id: "none", label: "Долг клиента", value: "0", note: "Счетов и оплат нет" }];
  return balances.map(row => {
    const minor = BigInt(row.minor);
    return minor < 0n
      ? { id: row.currency, label: `Аванс клиента · ${row.currency}`, value: amount((-minor).toString(), row.currency), tone: "warning" as const }
      : { id: row.currency, label: `Долг клиента · ${row.currency}`, value: amount(row.minor, row.currency),
        ...BigInt(row.advanceMinor) > 0n ? { note: `учтён аванс ${amount(row.advanceMinor, row.currency)}, ещё не зачтённый в счёт` } : {} };
  });
}

/** «Регистр сверен» or what differs; never a repair. */
export function checkText(check: RegisterCheck) {
  const parts = [
    check.missing.length ? `не проведено движений: ${check.missing.length}` : "",
    check.extra.length ? `документ больше не даёт движений: ${check.extra.length}` : "",
    check.changed.length ? `документ изменился (сумма, клиент или договор): ${check.changed.length}` : "",
    check.negative?.length ? `счёт оплачен сверх суммы: ${check.negative.length}` : "",
    check.doubleLinked?.length ? `поступление связано дважды — распределением и прежней сверкой (отвяжите одну из связей): ${check.doubleLinked.length}` : "",
    ...(check.conflicts ?? []).filter(row => row.choice === null).map(conflictText),
  ].filter(Boolean);
  const unassigned = check.unassigned.length ? ` Счетов без договора (не проводятся): ${check.unassigned.length}.` : "";
  const notes = [
    unassigned,
    check.unassignedPayments?.length ? ` Поступлений без договора (ни в одном остатке): ${check.unassignedPayments.length}.` : "",
    check.withoutVat?.length ? ` Выпущены без IVA в итоге: ${check.withoutVat.length}.` : "",
    check.duplicates?.length ? ` Перенесённых счетов с номером выпущенного (учтены один раз): ${check.duplicates.length}.` : "",
  ].join("");
  // Tax audit 18: the register holds the advance right; a document is missing — the invoice of the advance.
  const advance = check.advanceWithVat?.length ? { advance: `Аванс с IVA требует счёта на аванс — ${check.advanceWithVat.length > 1 ? "договоры" : "договор"} `
    + `${check.advanceWithVat.join(", ")}. IVA аванса начисляется при получении (LIVA ст. 75.Dos): до счёта на аванс он не входит в 303 `
    + "(блок «Не учтено: авансы») и попадает в доход 130." } : {};
  // Small slice 3: what a receipt brought beyond its IVA invoices is income — an advance or a refund, the accountant's question.
  const overpaid = check.overpaidIncome?.length ? { overpaid: overpaidByContract(check.overpaidIncome)
    .map(([contract, currency, minor]) => overpaidContractNote(contract, minor, currency)).join(" ") } : {};
  return check.ok ? { ok: true, text: `Регистр сверен с документами: движений ${check.moves}.${notes}`, ...advance, ...overpaid }
    : { ok: false, ...advance, ...overpaid, text: `Расхождение регистра и документов: ${parts.join(", ")}. Само не исправляется: посмотрите исправление — `
      + `сторно прежних движений и движения по документам, как они есть сейчас.${notes}` };
}

/** «7 856,00», «7856», «7856.5» → minor units of a two-place currency; null when it is not a positive sum. */
export function parseAmount(text: string): string | null {
  const match = /^([0-9]{1,15})(?:[.,]([0-9]{1,2}))?$/.exec(text.replace(/[\s ]/gu, ""));
  if (!match) return null;
  const minor = BigInt(match[1]) * 100n + BigInt((match[2] ?? "0").padEnd(2, "0"));
  return minor > 0n ? minor.toString() : null;
}

/** Moves of a period (dates inclusive); open ends read as unbounded. */
export function movesOf(moves: readonly SettlementMove[], from: string, through: string) {
  return moves.filter(move => (!from || move.date >= from) && (!through || move.date <= through));
}
