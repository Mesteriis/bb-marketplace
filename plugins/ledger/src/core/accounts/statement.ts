// What a bank statement of an owner's account yields: operations for the bank ledger and the balances it reports.
import type { BankOperation } from "../reconciliation/csv.ts";
import { AccountError } from "./model.ts";

/** The last balance the bank printed for one currency (and product) of the account. */
export type StatementBalance = { currency: string; product: string; on: string; minor: string };
export type AccountStatement = {
  operations: BankOperation[];
  balances: StatementBalance[];
  /** Rows left out by their state, e.g. cancelled card payments. */
  skipped?: Record<string, number>;
};

export const maxStatementCharacters = 20_000_000;

/** RFC 4180 rows; quoted fields may hold commas, quotes and line breaks. */
export function csvRows(text: string): string[][] {
  if (text.length > maxStatementCharacters) throw new AccountError("invalid", "Выписка превышает допустимый размер.");
  const input = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const field = /(?:"((?:[^"]|"")*)"|([^",\n]*))(,|\n|$)/y;
  const rows: string[][] = [];
  let row: string[] = [];
  let offset = 0;
  while (offset < input.length) {
    field.lastIndex = offset;
    const match = field.exec(input);
    if (!match || field.lastIndex === offset && match[3] === "") {
      throw new AccountError("invalid", `Некорректная строка CSV №${rows.length + 1}.`);
    }
    row.push(match[1]?.replace(/""/g, '"') ?? match[2]);
    offset = field.lastIndex;
    if (match[3] === ",") continue;
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  }
  return rows;
}

const cardOperation = /tarjeta|\bcard\b|карт/iu;
// 13–19 digits, whole or grouped by single spaces or hyphens, not glued to letters or other digits (an IBAN's tail).
const cardNumber = /(?<![\p{L}\d])(?<!\d[ -])\d(?:[ -]?\d){12,18}(?![ -]?\d)/gu;

function luhn(digits: string) {
  let sum = 0;
  for (let index = 0; index < digits.length; index++) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * Card numbers keep only their last four digits: 13–19 digits passing the Luhn check, in a card operation (the text
 * names a card, or `cardOperation` says so). SEPA, tax and transfer references stay whole.
 */
export function maskCards(text: string, cardContext = cardOperation.test(text)) {
  if (!cardContext) return text;
  return text.replace(cardNumber, match => {
    const digits = match.replace(/\D/g, "");
    return luhn(digits) ? `•• ${digits.slice(-4)}` : match;
  });
}

/** A decimal amount in minor units («-12.5» → «-1250»). */
export function minorOf(value: string, row: number) {
  const match = /^(-?)(\d{1,18})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new AccountError("invalid", `Некорректная сумма в строке ${row}.`);
  return BigInt(match[1] + match[2] + (match[3] ?? "").padEnd(2, "0")).toString();
}
