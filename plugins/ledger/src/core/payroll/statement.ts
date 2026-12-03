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
// Thousands may be separated by a space or not at all.
const signed = "([+-])(\\d{1,3}(?: \\d{3})+|\\d+)\\.(\\d{2})";
const amounts = new RegExp(`^${signed} \\S+ ${signed} ₽(?: (.*))?$`);
const total = /^(\d{1,3}(?: \d{3})+|\d+)[,.](\d{2}) ₽$/;
const card = /^(\d{4}|—)$/;
const license = /[«"]TBank[»"] universal license/;
const bankCodes = /^BIC \d/;
const pageNumber = /^(Page )?\d{1,3}( (of|из|\/) \d{1,3})?$/i;
// Column titles of the operations table; the bank (or the text extraction) may break them across lines differently.
const headerPhrases = ["Transaction description", "in the card currency", "and its currency", "Transaction amount",
  "Date of processing", "of the transaction", "Date and time", "Card", "number"];
const distinctive = headerPhrases.slice(0, 7);

/** A line made only of column titles; «Card»/«number» alone count only right after another title line. */
function headerLine(line: string, afterHeader: boolean) {
  const rest = headerPhrases.reduce((text, phrase) => text.split(phrase).join(" "), line);
  return !rest.trim() && (afterHeader || distinctive.some(phrase => line.includes(phrase)));
}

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
  let afterHeader = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].replace(/[\s    ]+/gu, " ").trim();
    if (!line) continue;
    afterHeader = headerLine(line, afterHeader);
    if (afterHeader) continue;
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

const label = /^(Replenishment|Expenses):$/;
const labelled = /^(?:(Replenishment|Expenses): ?(.+)|(.+?) ?(Replenishment|Expenses):)$/;
/** A totals label, a labelled sum, or a bare «3 696 253,23 ₽» (operation amounts use a dot and a sign). */
const isTotals = (line: string) => line.startsWith("Replenishment:") || line.startsWith("Expenses:") || labelled.test(line) || total.test(line);

/**
 * The closing totals after the last operation: «Replenishment:»/«Expenses:» with their sums, either on one line
 * (sum before or after the label) or labels and sums on separate lines in any order, matched by position.
 */
function readTotals(lines: readonly string[]) {
  const found: Partial<Record<"Replenishment" | "Expenses", string>> = {};
  const labels: ("Replenishment" | "Expenses")[] = [];
  const sums: string[] = [];
  for (const line of lines) {
    const own = label.exec(line);
    if (own) {
      labels.push(own[1] as "Replenishment" | "Expenses");
      continue;
    }
    const inline = labelled.exec(line);
    const text = inline ? (inline[2] ?? inline[3]) : line;
    const match = total.exec(text);
    if (!match) continue;
    if (inline) found[(inline[1] ?? inline[4]) as "Replenishment" | "Expenses"] ??= kopecks("", match[1], match[2]);
    else sums.push(kopecks("", match[1], match[2]));
  }
  labels.forEach((name, index) => { if (sums[index] !== undefined) found[name] ??= sums[index]; });
  if (found.Replenishment === undefined || found.Expenses === undefined) {
    throw new ReconciliationError("В справке не найдены итоги «Replenishment» и «Expenses».");
  }
  return { incomingMinor: found.Replenishment, outgoingMinor: found.Expenses };
}

export function parseTbankStatement(source: readonly string[]): ParsedStatement {
  const lines = clean(source);
  const operations: StatementOperation[] = [];
  let end = 0;
  for (let index = 0; index < lines.length;) {
    // A header amount («Amount of available balance …: 342 914.21 ₽» split onto its own line) is not the totals yet.
    if (operations.length && isTotals(lines[index])) break;
    if (!startsOperation(lines, index)) {
      index++;
      continue;
    }
    const money = amounts.exec(lines[index + 4])!;
    const description = money[7] ? [money[7]] : [];
    // A block ends at its card line, or where the next operation or the totals begin.
    let next = index + 5;
    // Four digits followed by another card-like line are part of the description, not the card.
    const cardAt = (at: number) => card.test(lines[at] ?? "") && !card.test(lines[at + 1] ?? "");
    while (next < lines.length && !cardAt(next) && !startsOperation(lines, next) && !isTotals(lines[next])) {
      description.push(lines[next++]);
    }
    let number: string | null = null;
    if (cardAt(next)) {
      number = lines[next] === "—" ? null : lines[next];
      next++;
    } else {
      // Without a card line the card cell joined the amount row («Transfer 9629», «Service fee —»), or, failing
      // that, its four digits close the description.
      const inRow = description.length ? / (\d{4}|—)$/.exec(description[0]) : null;
      const last = description.length - 1;
      const trailing = inRow ? null : last >= 0 ? / (\d{4})$/.exec(description[last]) : null;
      if (inRow) {
        number = inRow[1] === "—" ? null : inRow[1];
        description[0] = description[0].slice(0, inRow.index);
      } else if (trailing) {
        number = trailing[1];
        description[last] = description[last].slice(0, trailing.index);
      }
    }
    const text = description.filter(Boolean).join(" ");
    if (!text || text.length > 4096) throw new ReconciliationError(`Не удалось разобрать операцию №${operations.length + 1} справки.`);
    operations.push({
      date: isoDate(lines[index])!, time: lines[index + 1], processedOn: isoDate(lines[index + 2])!, processedAt: lines[index + 3],
      minor: kopecks(money[4], money[5], money[6]), description: text, card: number,
    });
    index = end = next;
  }
  if (!operations.length) throw new ReconciliationError("В справке не найдено ни одной операции.");
  const totals = readTotals(lines.slice(end));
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
