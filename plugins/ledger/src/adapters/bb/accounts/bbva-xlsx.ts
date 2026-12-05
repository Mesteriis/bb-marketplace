// BBVA «Últimos movimientos» and period exports (XLSX). Identifiers repeat the rule of the earlier import script, so
// operations already loaded keep their identity: sha256 of Python's json.dumps of the row, first 32 hex digits.
import { createHash } from "node:crypto";
import { AccountError } from "../../../core/accounts/model.ts";
import { maskCards, type AccountStatement } from "../../../core/accounts/statement.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import { textOf, workbookRows, type Cell } from "./xlsx-reader.ts";

const titles = ["F.Valor", "Fecha", "Concepto", "Movimiento", "Importe", "Divisa", "Disponible", "Divisa", "Observaciones"];
const invalid = (message: string) => new AccountError("invalid", message);

/** Python's str.strip(): its whitespace includes \x1c–\x1f and \x85 but not U+FEFF. */
const strip = (text: string) =>
  text.replace(/^[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, "");

/** Decimal digits rounded half to even, like Python's format(Decimal(x), '.2f'). */
function roundDecimal(sign: string, whole: string, fraction: string) {
  const kept = BigInt((whole || "0") + fraction.slice(0, 2).padEnd(2, "0"));
  const rest = fraction.slice(2);
  const up = rest && (rest[0] > "5" || (rest[0] === "5" && (/[1-9]/.test(rest.slice(1)) || kept % 2n === 1n)));
  const value = kept + (up ? 1n : 0n);
  const digits = value.toString().padStart(3, "0");
  const text = `${digits.slice(0, -2)}.${digits.slice(-2)}`;
  return value === 0n || sign !== "-" ? text : `-${text}`;
}

/** The amount as the earlier script printed it: a number cell went through a float, a text cell through Decimal. */
function money(cell: Cell | undefined, line: number) {
  if (cell === undefined) throw invalid(`Нет суммы в строке ${line}.`);
  if ("number" in cell) {
    const value = Number(cell.number);
    if (!Number.isFinite(value)) throw invalid(`Некорректная сумма в строке ${line}.`);
    // A binary double is a tie at two decimals only for fractions of 1/8; Python then rounds half to even.
    const exact = /^(-?)(\d+)\.(\d+)$/.exec(value.toFixed(3));
    if (exact && Number.isInteger(value * 8) && exact[3].endsWith("5")) return roundDecimal(exact[1], exact[2], exact[3]);
    const fixed = value.toFixed(2);
    return fixed === "-0.00" ? "0.00" : fixed;
  }
  const match = /^([+-]?)(\d*)(?:[.,](\d*))?$/.exec(cell.text.trim());
  if (!match || !(match[2] || match[3])) throw invalid(`Некорректная сумма в строке ${line}.`);
  return roundDecimal(match[1], match[2], match[3] ?? "");
}

function day(cell: Cell | undefined, line: number) {
  if (cell && "number" in cell) {
    const serial = Number(cell.number);
    if (Number.isInteger(serial) && serial > 0 && serial < 100_000) {
      return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
    }
  }
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(textOf(cell).trim());
  const iso = match && `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  if (!iso || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) throw invalid(`Некорректная дата в строке ${line}.`);
  return iso;
}

const minorOf = (amount: string) => BigInt(amount.replace(".", "")).toString();
const pythonJson = (values: readonly string[]) => `[${values.map(value => JSON.stringify(value)).join(", ")}]`;

/** The row of BBVA's column titles, or -1. */
export const bbvaHeaderRow = (rows: Cell[][]) =>
  rows.findIndex(row => titles.every((title, index) => textOf(row[index + 1]).trim() === title));

export function parseBbvaWorkbook(account: string, bytes: Uint8Array): AccountStatement {
  return parseBbvaRows(account, workbookRows(bytes));
}

export function parseBbvaRows(account: string, rows: Cell[][]): AccountStatement {
  const start = bbvaHeaderRow(rows);
  if (start < 0) throw invalid("Это не выписка BBVA: не найдена строка заголовков «F.Valor, Fecha, Concepto…».");
  const operations: (BankOperation & { balance: string })[] = [];
  const seen = new Set<string>();
  rows.slice(start + 1).forEach((row, index) => {
    const line = start + index + 2;
    if (row.slice(1, 10).every(cell => !textOf(cell).trim())) return;
    const posted = day(row[2], line);
    const valueDate = day(row[1], line);
    const amount = money(row[5], line);
    const currency = textOf(row[6]).trim();
    const balance = money(row[7], line);
    if (!/^[A-Z]{3}$/.test(currency)) throw invalid(`Некорректная валюта в строке ${line}.`);
    const parts = [row[3], row[4], row[9]].map(cell => strip(textOf(cell))).filter(Boolean);
    const description = [...new Set(parts)].join(" · ");
    const digest = createHash("sha256").update(pythonJson([posted, valueDate, amount, textOf(row[6]), balance, description]))
      .digest("hex").slice(0, 32);
    const id = `bbva-${digest}`;
    if (seen.has(id)) throw invalid(`Строка ${line} повторяет предыдущую операцию.`);
    seen.add(id);
    if (minorOf(amount) === "0") return;
    operations.push({ account, id, date: posted, minor: minorOf(amount), currency,
      description: maskCards(description).slice(0, 4096), balance: minorOf(balance) });
  });
  if (!operations.length) throw invalid("В выписке BBVA нет операций.");
  // «Últimos movimientos» lists the newest first; the period export may list the oldest first.
  // Rows of one day keep the bank's order: the export lists the newest first.
  const newestFirst = operations[0].date >= operations[operations.length - 1].date;
  const latest = newestFirst ? operations[0] : operations[operations.length - 1];
  return {
    operations: operations.map(({ balance: _, ...operation }) => operation),
    balances: [{ currency: latest.currency, product: "", on: latest.date, minor: latest.balance }],
  };
}
