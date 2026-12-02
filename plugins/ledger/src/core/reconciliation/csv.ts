import { z } from "zod";
import { ReconciliationError } from "./payment.ts";

export type OperationKey = { account: string; id: string };
export type BankOperation = OperationKey & {
  date: string;
  minor: string;
  currency: string;
  description: string;
};

const columns = ["id", "date", "amount", "currency", "description"];
const amountPattern = /^(-?)([0-9]{1,18})(?:[.,]([0-9]{1,2}))?$/;
const dateSchema = z.iso.date();

export function validateBankKey(value: string) {
  if (typeof value !== "string" || value.trim() !== value || !/^[^\x00-\x1f\x7f]{1,256}$/u.test(value)) {
    throw new ReconciliationError("Некорректный идентификатор счёта или банковской операции.");
  }
}

export function parseStatement(account: string, csv: string): BankOperation[] {
  validateBankKey(account);
  if (typeof csv !== "string" || csv.length > 10_000_000) {
    throw new ReconciliationError("Размер CSV превышает допустимый предел или формат не поддерживается.");
  }

  const input = csv.replace(/^\ufeff/, "").replace(/\r\n/g, "\n");
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))([,\n]|$)/y;
  const operations: BankOperation[] = [];
  let record = 0;
  let row: string[] = [];
  let offset = 0;

  function invalid(): never {
    throw new ReconciliationError(`Некорректная запись CSV №${record + 1}.`);
  }

  function readRow() {
    if (row.length !== columns.length) invalid();
    if (record === 0) {
      if (!columns.every((column, i) => row[i] === column)) invalid();
      return;
    }
    const [id, date, amount, currency, description] = row;
    const match = amountPattern.exec(amount);
    if (!match || !dateSchema.safeParse(date).success || !/^(EUR|RUB|USD|GBP|CHF)$/.test(currency)) return invalid();
    try {
      validateBankKey(id);
    } catch {
      return invalid();
    }
    const [, sign, whole, fraction = ""] = match;
    const minor = BigInt(sign + whole + fraction.padEnd(2, "0"));
    if (minor === 0n || description.length > 4096 || description.includes("\0")) invalid();
    operations.push({ account, id, date, minor: minor.toString(), currency, description });
  }

  while (offset < input.length || row.length > 0) {
    field.lastIndex = offset;
    const match = field.exec(input);
    if (!match) return invalid();
    row.push(match[1]?.replace(/""/g, '"') ?? match[2]);
    offset = field.lastIndex;
    if (row.length > columns.length) invalid();
    if (match[3] === ",") continue;
    readRow();
    record++;
    row = [];
  }

  if (operations.length === 0) return invalid();
  return operations;
}
