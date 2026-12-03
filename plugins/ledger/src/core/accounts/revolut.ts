// Revolut statement CSV (Russian interface). Only completed rows are taken; a fee becomes its own operation, so the
// operations of a product and currency add up to the change of the balance the bank printed.
import type { BankOperation } from "../reconciliation/csv.ts";
import { AccountError } from "./model.ts";
import { csvRows, maskCards, minorOf, type AccountStatement, type StatementBalance } from "./statement.ts";

const columns = ["Тип", "Продукт", "Дата начала", "Дата выполнения", "Описание", "Сумма", "Комиссия", "Валюта", "State", "Остаток средств"];
const completed = "ВЫПОЛНЕНО";
// Operation types that go through a card.
const cardTypes = new Set(["Платеж по карте", "Возврат на карту", "Банкомат"]);
const mainProducts = new Set(["Текущий", "Current"]);
const stamp = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/;

type Row = { line: number; product: string; currency: string; date: string; time: string; amount: bigint; fee: bigint;
  balance: bigint; type: string; description: string };

/** Balances follow each other within a product and currency: the next = the previous + amount − fee. */
function chained(rows: readonly Row[]) {
  for (let index = 1; index < rows.length; index++) {
    const { balance, amount, fee } = rows[index];
    if (balance !== rows[index - 1].balance + amount - fee) return rows[index].line;
  }
  return null;
}

export function parseRevolut(account: string, text: string): AccountStatement {
  const [head, ...body] = csvRows(text);
  if (!head || head.length !== columns.length || columns.some((name, index) => head[index].trim() !== name)) {
    throw new AccountError("invalid", "Это не выписка Revolut: шапка не совпадает с «Тип, Продукт, … Остаток средств».");
  }
  const skipped: Record<string, number> = {};
  const groups = new Map<string, Row[]>();
  body.forEach((cells, index) => {
    const line = index + 2;
    if (cells.length !== columns.length) throw new AccountError("invalid", `Некорректная строка ${line} выписки Revolut.`);
    const [type, product, , done, description, amount, fee, currency, state, balance] = cells.map(cell => cell.trim());
    if (state !== completed) {
      skipped[state || "—"] = (skipped[state || "—"] ?? 0) + 1;
      return;
    }
    const when = stamp.exec(done);
    if (!when || !/^[A-Z]{3}$/.test(currency) || !product || !type) {
      throw new AccountError("invalid", `Некорректная строка ${line} выписки Revolut.`);
    }
    const row: Row = { line, product, currency, date: when[1], time: when[2].length === 5 ? `${when[2]}:00` : when[2],
      amount: BigInt(minorOf(amount, line)), fee: BigInt(minorOf(fee || "0", line)), balance: BigInt(minorOf(balance, line)),
      type, description: maskCards(description, cardTypes.has(type) || undefined) };
    const key = `${product}\u0000${currency}`;
    groups.set(key, [...groups.get(key) ?? [], row]);
  });
  const operations: BankOperation[] = [];
  const balances: StatementBalance[] = [];
  const seen = new Map<string, number>();
  for (const rows of groups.values()) {
    const broken = chained(rows);
    const ordered = broken === null ? rows : chained([...rows].reverse()) === null ? [...rows].reverse() : null;
    if (!ordered) throw new AccountError("invalid", `Цепочка остатков Revolut не сходится: строка ${broken}.`);
    const last = ordered[ordered.length - 1];
    balances.push({ currency: last.currency, product: last.product, on: last.date, minor: last.balance.toString() });
  }
  const all = [...groups.values()].flat().sort((a, b) => a.line - b.line);
  for (const row of all) {
    const base = `revolut:${row.product}:${row.currency}:${row.date}T${row.time}:${row.amount}:${row.fee}:${row.balance}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const id = count > 1 ? `${base}#${count}` : base;
    const prefix = mainProducts.has(row.product) ? "" : `[${row.product}] `;
    const description = `${prefix}${row.type}: ${row.description}`.slice(0, 4096);
    const common = { account, date: row.date, currency: row.currency };
    if (row.amount !== 0n) operations.push({ ...common, id, minor: row.amount.toString(), description });
    if (row.fee !== 0n) {
      operations.push({ ...common, id: `${id}:fee`, minor: (-row.fee).toString(), description: `Комиссия Revolut · ${description}` });
    }
  }
  if (!operations.length) throw new AccountError("invalid", "В выписке Revolut нет выполненных операций.");
  return { operations, balances, skipped };
}
