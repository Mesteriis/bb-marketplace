// Santander España «export_excel» (XLSX): a header block (product, IBAN, export time, holder, balance), then
// «Movimientos» with the operations newest first. Every value is text: «−1.234,56» with U+2212 or ASCII minus.
//
// Identity: sha256 of the row's own facts — operation and value dates, amount, currency, the balance after the
// operation and the concept — first 32 hex digits. The balance after the operation tells apart equal operations of one
// day, and a later, longer statement prints the same balance for the same row, so overlapping periods add only the new
// rows. Should two rows still coincide (the balance came back to the same figure), the newer one carries its ordinal
// among them counted from the oldest, which a longer statement covering the same day repeats.
import { createHash } from "node:crypto";
import { compactIban } from "../../../core/accounts/checks.ts";
import { AccountError } from "../../../core/accounts/model.ts";
import { maskCards, type AccountStatement } from "../../../core/accounts/statement.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import { textOf, workbookRows, type Cell } from "./xlsx-reader.ts";

const titles = ["Fecha operación", "Fecha valor", "Concepto", "Importe", "Saldo", "Divisa"];
const invalid = (message: string) => new AccountError("invalid", message);
const cell = (row: Cell[] | undefined, column: number) => textOf(row?.[column]).trim();

/** The row of Santander's column titles, or -1. */
export const santanderHeaderRow = (rows: Cell[][]) =>
  rows.findIndex(row => titles.every((title, index) => cell(row, index) === title));

/** A cell quoted in a refusal: long digit runs (a card, an account) keep their last four digits, at most 40 characters. */
function quoted(text: string) {
  const hidden = text.replace(/\d[\d -]{6,}\d/gu, run => {
    const digits = run.replace(/\D/gu, "");
    return digits.length >= 8 ? `•• ${digits.slice(-4)}` : run;
  });
  return hidden.length > 40 ? `${hidden.slice(0, 40)}…` : hidden;
}

/** «−1.234,56» → -123456n; U+2212 and ASCII minus alike, thousands by dots. */
function minorOf(text: string, what: string, line: number) {
  const match = /^([−-]?)(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})$/u.exec(text);
  if (!match) throw invalid(`Некорректная ${what} в строке ${line}: «${quoted(text)}».`);
  const value = BigInt(match[2].replaceAll(".", "") + match[3]);
  return match[1] ? -value : value;
}

/** An operation's date is exactly «dd/mm/yyyy»; the header's export time may follow its date after a space («05/12/2026 | 12:20:11»). */
function day(text: string, line: number, timed = false) {
  const match = (timed ? /^(\d{2})\/(\d{2})\/(\d{4})(?:\s|$)/u : /^(\d{2})\/(\d{2})\/(\d{4})$/u).exec(text);
  const iso = match && `${match[3]}-${match[2]}-${match[1]}`;
  if (!iso || Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {
    throw invalid(`Некорректная дата в строке ${line}: «${quoted(text)}».`);
  }
  return iso;
}

/** Card numbers keep their last four digits: in the part of the text after «TARJETA»/«TARJ» (up to a comma or the end)
 * every number of four digits or more, starred or grouped («TARJ. :*693836», «TARJ COMERCIO *693836», «TARJETA 4111 1111
 * 1111 1111»), and anywhere a run of 13–19 digits. A starred number elsewhere («STORE*1234567», «REF:*99887766») is left as
 * it is. */
function describe(concept: string) {
  const last4 = (run: string) => {
    const digits = run.replace(/\D/gu, "");
    return digits.length >= 4 ? `•• ${digits.slice(-4)}` : run;
  };
  const carded = concept.replace(/(\bTARJ(?:ETA)?\b\.?)([^,]*)/giu, (_, word: string, rest: string) =>
    word + rest.replace(/\*?\d(?:[\d -]*\d)?/gu, last4));
  const starred = carded.replace(/(?<!\d)\d{13,19}(?!\d)/gu, last4);
  return maskCards(starred).slice(0, 4096);
}

/** The cell right below a label of the header block («FECHA», «Saldo») in column D. */
function belowLabel(rows: Cell[][], end: number, label: string) {
  for (let index = 0; index < end; index++) {
    if (cell(rows[index], 3).toLowerCase() === label.toLowerCase()) return { row: rows[index + 1], line: index + 2 };
  }
  return undefined;
}

type Row = { line: number; posted: string; valueDate: string; concept: string; minor: bigint; amount: string;
  balance: bigint; balanceText: string; currency: string };

export function parseSantanderRows(account: string, rows: Cell[][], options: { iban?: string } = {}): AccountStatement {
  const start = santanderHeaderRow(rows);
  if (start < 0) {
    throw invalid(`Это не выписка Santander: не найдена строка заголовков «${titles.join(", ")}».`);
  }
  const dated = belowLabel(rows, start, "FECHA");
  const saldo = belowLabel(rows, start, "Saldo");
  const iban = compactIban(cell(dated?.row, 2));
  if (!dated || !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) throw invalid("В шапке выписки Santander нет IBAN счёта.");
  if (options.iban && compactIban(options.iban) !== iban) {
    throw invalid(`Выписка от другого счёта: IBAN в файле оканчивается на ${iban.slice(-4)}, у счёта — на ${compactIban(options.iban).slice(-4)}.`);
  }
  const exported = day(cell(dated.row, 3), dated.line, true);
  const stated = /^(\S+)\s+([A-Z]{3})$/.exec(cell(saldo?.row, 3));
  if (!saldo || !stated) throw invalid("В шапке выписки Santander нет остатка счёта.");
  const [, statedText, statedCurrency] = stated;
  const statedMinor = minorOf(statedText, "сумма остатка", saldo.line);

  const parsed: Row[] = [];
  rows.slice(start + 1).forEach((row, index) => {
    const line = start + index + 2;
    if ([0, 1, 2, 3, 4, 5].every(column => !cell(row, column))) return;
    const currency = cell(row, 5);
    if (!/^[A-Z]{3}$/.test(currency)) throw invalid(`Некорректная валюта в строке ${line}.`);
    if (currency !== statedCurrency) {
      throw invalid(`В строке ${line} валюта ${currency}, а остаток выписки в ${statedCurrency}: в одной выписке Santander одна валюта.`);
    }
    const amount = cell(row, 3);
    const balanceText = cell(row, 4);
    parsed.push({ line, posted: day(cell(row, 0), line), valueDate: day(cell(row, 1), line), concept: cell(row, 2),
      minor: minorOf(amount, "сумма", line), amount, balance: minorOf(balanceText, "сумма остатка", line), balanceText, currency });
  });
  if (!parsed.length) throw invalid("В выписке Santander нет операций.");

  // Newest first: each row's balance is the older row's balance plus its amount.
  for (let index = parsed.length - 2; index >= 0; index--) {
    const [current, older] = [parsed[index], parsed[index + 1]];
    if (older.balance + current.minor !== current.balance) {
      const money = (text: string) => `${text} ${current.currency}`;
      throw invalid(`Выписка Santander неполная или повреждена: в строке ${current.line} остаток ${money(current.balanceText)} не равен `
        + `остатку предыдущей операции ${money(older.balanceText)} плюс сумма ${money(current.amount)}.`);
    }
  }
  if (parsed[0].balance !== statedMinor) {
    throw invalid(`Остаток в шапке выписки Santander (${statedText} ${statedCurrency}) не совпадает с остатком после последней `
      + `операции (${parsed[0].balanceText} ${statedCurrency}).`);
  }

  const seen = new Map<string, number>();
  const operations: BankOperation[] = [];
  for (const row of [...parsed].reverse()) {
    const digest = createHash("sha256").update(JSON.stringify(["santander-v1", row.posted, row.valueDate, row.minor.toString(),
      row.currency, row.balance.toString(), row.concept])).digest("hex").slice(0, 32);
    const ordinal = (seen.get(digest) ?? 0) + 1;
    seen.set(digest, ordinal);
    if (row.minor === 0n) continue;
    operations.push({ account, id: ordinal > 1 ? `santander-${digest}-${ordinal}` : `santander-${digest}`, date: row.posted,
      minor: row.minor.toString(), currency: row.currency, description: describe(row.concept) });
  }
  return {
    operations: operations.reverse(),
    balances: [{ currency: statedCurrency, product: "", on: exported, minor: statedMinor.toString() }],
  };
}

export function parseSantanderWorkbook(account: string, bytes: Uint8Array, options: { iban?: string } = {}) {
  return parseSantanderRows(account, workbookRows(bytes), options);
}
