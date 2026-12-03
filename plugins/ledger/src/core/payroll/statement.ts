// T-Bank «Справка о движении средств» (English version) as text lines. Only operations and the closing totals are read:
// the header with the holder's name, address, passport and account number is skipped and never returned or quoted.
import type { BankOperation } from "../reconciliation/csv.ts";
import { ReconciliationError } from "../reconciliation/payment.ts";
import { rubles } from "./money.ts";

export type StatementOperation = {
  date: string; time: string; processedOn: string; processedAt: string;
  /** Signed, in kopecks, in the card's (the account's) currency. */
  minor: string;
  description: string;
  /** The card's last four digits, or null for «—». */
  card: string | null;
};
export type ParsedStatement = {
  operations: StatementOperation[];
  totals: { incomingMinor: string; outgoingMinor: string };
};

const date = /^(\d{2})\.(\d{2})\.(\d{4})$/;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;
const signed = "([+-])(\\d{1,3}(?: \\d{3})*)\\.(\\d{2})";
const amounts = new RegExp(`^${signed} \\S+ ${signed} ₽(?: (.*))?$`);
const total = /^(\d{1,3}(?: \d{3})*)[,.](\d{2}) ₽$/;
const card = /^(\d{4}|—)$/;
const license = /[«"]TBank[»"] universal license/;
const bankCodes = /^BIC \d/;
const pageNumber = /^(Page )?\d{1,3}( (of|из|\/) \d{1,3})?$/i;
const header = ["Date and time", "of the transaction", "Date of processing", "of the transaction", "Transaction amount",
  "and its currency", "Transaction amount", "in the card currency", "Transaction description Card", "number"];

function isoDate(value: string) {
  const match = date.exec(value);
  if (!match) return null;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

const kopecks = (sign: string, whole: string, fraction: string) =>
  BigInt(sign + whole.replaceAll(" ", "") + fraction).toString();

/** Spaces of every kind become one plain space; the bank's page footer and repeated table header are dropped. */
function clean(lines: readonly string[]) {
  const kept: string[] = [];
  let footer = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/[\s    ]+/gu, " ").trim();
    if (!line) continue;
    if (header.every((title, offset) => lines[index + offset]?.replace(/\s+/gu, " ").trim() === title)) {
      index += header.length - 1;
      continue;
    }
    const stuck = license.exec(line);
    if (stuck) {
      const before = line.slice(0, stuck.index).trim();
      if (before) kept.push(before);
      footer = true;
      continue;
    }
    if (bankCodes.test(line) || (footer && pageNumber.test(line))) continue;
    footer = false;
    kept.push(line);
  }
  return kept;
}

function startsOperation(lines: readonly string[], at: number) {
  const [day, clock, processed, processedClock, money] = lines.slice(at, at + 5);
  return Boolean(money && isoDate(day) && time.test(clock) && isoDate(processed) && time.test(processedClock) && amounts.test(money));
}

function readTotals(lines: readonly string[]) {
  const start = lines.findIndex(line => line.startsWith("Replenishment:"));
  const values = start < 0 ? [] : lines.slice(start).flatMap(line => {
    const text = line.replace(/^(Replenishment|Expenses):/, "").trim();
    const match = total.exec(text);
    return match ? [kopecks("", match[1], match[2])] : [];
  });
  if (values.length < 2 || !lines.slice(start).some(line => line.startsWith("Expenses:"))) {
    throw new ReconciliationError("В справке не найдены итоги «Replenishment» и «Expenses».");
  }
  return { incomingMinor: values[0], outgoingMinor: values[1] };
}

export function parseTbankStatement(source: readonly string[]): ParsedStatement {
  const lines = clean(source);
  const operations: StatementOperation[] = [];
  for (let index = 0; index < lines.length;) {
    if (lines[index].startsWith("Replenishment:")) break;
    if (!startsOperation(lines, index)) {
      index++;
      continue;
    }
    const money = amounts.exec(lines[index + 4])!;
    const description = money[7] ? [money[7]] : [];
    let next = index + 5;
    while (next < lines.length && !card.test(lines[next]) && !startsOperation(lines, next) && !lines[next].startsWith("Replenishment:")) {
      description.push(lines[next++]);
    }
    if (!card.test(lines[next] ?? "")) {
      throw new ReconciliationError(`Не удалось разобрать операцию №${operations.length + 1} справки.`);
    }
    const text = description.join(" ");
    if (!text || text.length > 4096) throw new ReconciliationError(`Не удалось разобрать операцию №${operations.length + 1} справки.`);
    operations.push({
      date: isoDate(lines[index])!, time: lines[index + 1], processedOn: isoDate(lines[index + 2])!, processedAt: lines[index + 3],
      minor: kopecks(money[4], money[5], money[6]), description: text, card: lines[next] === "—" ? null : lines[next],
    });
    index = next + 1;
  }
  if (!operations.length) throw new ReconciliationError("В справке не найдено ни одной операции.");
  const totals = readTotals(lines);
  let incoming = 0n;
  let outgoing = 0n;
  for (const operation of operations) {
    const value = BigInt(operation.minor);
    if (value > 0n) incoming += value;
    else outgoing -= value;
  }
  if (incoming.toString() !== totals.incomingMinor) {
    throw new ReconciliationError(`Итоги справки не совпали с операциями: поступления ${rubles(totals.incomingMinor)} в справке, ${rubles(incoming)} в операциях.`);
  }
  if (outgoing.toString() !== totals.outgoingMinor) {
    throw new ReconciliationError(`Итоги справки не совпали с операциями: расходы ${rubles(totals.outgoingMinor)} в справке, ${rubles(outgoing)} в операциях.`);
  }
  return { operations, totals };
}

/**
 * Operations of the employment account. The identifier is built from what the bank prints for the operation, so the
 * same or an overlapping statement yields the same identifiers; identical operations in one minute are numbered.
 */
export function statementOperations(account: string, statement: ParsedStatement): BankOperation[] {
  const seen = new Map<string, number>();
  return statement.operations.map(row => {
    const base = `tbank:${row.date}T${row.time}/${row.processedOn}T${row.processedAt}/${row.minor}/${row.card ?? "-"}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { account, id: count > 1 ? `${base}#${count}` : base, date: row.date, minor: row.minor, currency: "RUB", description: row.description };
  });
}
