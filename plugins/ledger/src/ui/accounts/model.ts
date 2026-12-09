// Words and figures of the «Банковские счета» screen, kept apart from the markup.
import { accountTitle, type AccountView } from "../../core/accounts/model.ts";
import type { CountryBalances } from "../../core/accounts/balances.ts";
import type { StatementFormat } from "../../core/accounts/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type BalanceRow = CountryBalances["accounts"][number]["rows"][number];

const countries: Record<string, string> = { ES: "Испания", RU: "Россия", LT: "Литва", DE: "Германия", GB: "Великобритания" };
export const countryName = (code: string) => countries[code] ?? code;
export const countryChoices = Object.entries(countries).map(([id, label]) => ({ id, label }));

export const purposeLabels: Record<AccountView["purpose"], string> = {
  personal: "Личный", business: "Предпринимательский", employment: "Трудовой",
};
export const kindLabels: Record<AccountView["kind"], string> = {
  current: "Текущий", credit: "Кредитная карта", cash: "Наличные (кошелёк)", savings: "Накопительный (без реквизитов)",
};

/** «•• 1332», or what is missing for an account carried over without requisites. */
export const accountNumber = (account: Pick<AccountView, "mask" | "complete">) =>
  account.mask ?? (account.complete ? "—" : "Реквизиты не заполнены");

export { accountTitle } from "../../core/accounts/model.ts";

/** One balance as the owner reads it: the sum and its date; a credit card's debt and limit instead of a balance. */
export function balanceText(row: BalanceRow, limitMinor?: string | null) {
  const product = row.product && row.product !== "Текущий" ? `${row.product}: ` : "";
  const on = `на ${formatDay(row.on)}`;
  if (limitMinor !== undefined && limitMinor !== null) {
    return `${product}Долг ${amount(row.debtMinor ?? "0", row.currency)} из ${amount(limitMinor, row.currency)} · ${on}`;
  }
  return `${product}${amount(row.minor, row.currency)} · ${on}`;
}

/** The statement format from the file: XLSX (the server tells BBVA from Santander), Т-Банк PDF, Revolut or plain CSV. */
export function statementFormatOf(name: string, firstLine: string): StatementFormat | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".pdf")) return "tbank-pdf";
  if (!lower.endsWith(".csv")) return null;
  return firstLine.replace(/^﻿/, "").startsWith("Тип,Продукт,") ? "revolut-csv" : "csv";
}

export const formatLabels: Record<StatementFormat, string> = {
  xlsx: "XLSX", "bbva-xlsx": "BBVA XLSX", "santander-xlsx": "Santander XLSX", "tbank-pdf": "Т-Банк PDF", "revolut-csv": "Revolut CSV", csv: "CSV",
};

/** Comma- or space-separated currency codes, upper-cased and unique. */
export const parseCurrencies = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).map(code => code.trim().toUpperCase()).filter(Boolean))];

/**
 * The owner's accounts a contract may settle on: not archived, and no savings account (small slice 14 — it is kept without
 * requisites and is paid into from the owner's own accounts only).
 */
export function settlementChoices(accounts: readonly AccountView[]) {
  return accounts.filter(account => !account.archived && account.kind !== "savings")
    .map(account => ({ id: account.id, label: `${accountTitle(account)} · ${account.currencies.join(", ")}`, closed: Boolean(account.closedOn) }))
    .sort((a, b) => a.label.localeCompare(b.label, "ru"));
}

/** A decided transfer as the account card lists it (small slice 16). */
export type TransferDecision = {
  from: { account: string; id: string }; to: { account: string; id: string }; state: "confirmed" | "rejected"; manual: boolean; at: string;
  /** Confirmed by the ZenMoney sync: both sides of one ZenMoney transfer. */
  automatic?: true;
};

/** Who decided a transfer, as the card says it: the ZenMoney sync's confirmation is told apart from the owner's. */
export function decisionText(row: TransferDecision) {
  if (row.state === "rejected") return "Отклонён владельцем";
  if (row.automatic) return "Подтверждён автоматически по операции ZenMoney";
  return row.manual ? "Связан владельцем вручную" : "Подтверждён владельцем";
}
