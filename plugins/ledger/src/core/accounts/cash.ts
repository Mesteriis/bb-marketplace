// Cash wallets: a withdrawal at an ATM is a transfer into the wallet, a deposit is one out of it, and what the owner
// spent in cash comes from his count of the wallet's balance. Pure functions; the adapter stores the result.
import type { Category } from "../personal/categories.ts";
import type { Region } from "../personal/summary.ts";

export class CashError extends Error {
  readonly code: "invalid" | "conflict";
  constructor(code: CashError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export type CashMovementKind = "withdrawal" | "deposit";
const normal = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("ru");
// BBVA writes «Ret. efectivo a debito con tarj. en cajero. aut.» and «RET.EFECTIVO»: the abbreviation with or without a dot.
const withdrawal = /cajero|\bret\.? ?efectivo|retirada de efectivo|reintegro|disposicion de efectivo|\batm\b|cash withdrawal|банкомат|снятие наличн|выдача наличн/u;
const deposit = /ingreso en efectivo|ingreso efectivo|ingreso en cajero|cash deposit|внесение наличн/u;

/** A debit with the «Наличные» category or an ATM description is a withdrawal, a credit is a deposit. */
// Words every cash description holds, checked before the costly normalisation: most operations have none of them.
const hint = /cajero|efectivo|reintegro|atm|cash|банкомат|наличн/iu;

export function cashKind(description: string, minor: string, category: string | null): CashMovementKind | null {
  if (category !== "cash" && !hint.test(description.slice(0, 1000))) return null;
  const text = normal(description.slice(0, 1000));
  // A refund of a purchase made at a shop by the ATM is not cash.
  if (category !== "cash" && (!(withdrawal.test(text) || deposit.test(text)) || /devoluci|\bcompra/u.test(text))) return null;
  if (minor === "0") return null;
  return minor.startsWith("-") ? "withdrawal" : "deposit";
}

export type CashCandidate = {
  account: string; id: string; date: string; minor: string; currency: string; description: string; region: Region; category: string | null;
};
export type CashWallet = { id: string; region: Region; currency: string };
/** `wallet: null` — no wallet of the region and currency yet: confirming opens one. */
export type CashSuggestion = { operation: CashCandidate; wallet: string | null; region: Region; currency: string; kind: CashMovementKind };
export const cashRef = (account: string, id: string) => JSON.stringify([account, id]);

/**
 * Bank operations (never a wallet's own) that look like cash in or out of the wallet of their region and currency;
 * `taken` — operations already in a confirmed transfer, `dismissed` — the owner's «не наличные».
 */
export function cashSuggestions(operations: readonly CashCandidate[], wallets: readonly CashWallet[],
  taken: ReadonlySet<string>, dismissed: ReadonlySet<string>): CashSuggestion[] {
  const result: CashSuggestion[] = [];
  for (const operation of operations) {
    const ref = cashRef(operation.account, operation.id);
    if (taken.has(ref) || dismissed.has(ref)) continue;
    const kind = cashKind(operation.description, operation.minor, operation.category);
    if (!kind) continue;
    const wallet = wallets.find(row => row.region === operation.region && row.currency === operation.currency && row.id !== operation.account);
    // Cash is euros in Spain and roubles in Russia: another currency needs a wallet of its own first.
    if (!wallet && operation.currency !== (operation.region === "RU" ? "RUB" : "EUR")) continue;
    result.push({ operation, wallet: wallet?.id ?? null, region: operation.region, currency: operation.currency, kind });
  }
  return result.sort((a, b) => a.operation.date.localeCompare(b.operation.date) || a.operation.account.localeCompare(b.operation.account)
    || a.operation.id.localeCompare(b.operation.id));
}

/**
 * The wallet's balance walked from its last count (or from zero without one) over its later movements, credits of a
 * day first: the deepest point below zero is cash that came from somewhere the owner has not said yet.
 */
export function cashShortage(last: { on: string; minor: string } | null, movements: readonly { date: string; minor: string }[]) {
  const later = movements.filter(row => !last || row.date > last.on)
    .sort((a, b) => a.date.localeCompare(b.date) || Number(BigInt(b.minor) - BigInt(a.minor) > 0n) - Number(BigInt(b.minor) - BigInt(a.minor) < 0n));
  let balance = BigInt(last?.minor ?? "0");
  let lowest = 0n;
  let since: string | null = null;
  for (const row of later) {
    balance += BigInt(row.minor);
    if (balance < lowest) {
      lowest = balance;
      since = row.date;
    }
  }
  return lowest < 0n ? { shortMinor: (-lowest).toString(), since } : { shortMinor: "0", since: null };
}

export type CountResult = { opening: boolean; inMinor: string; outMinor: string; spentMinor: string };

/**
 * spent = previous balance + withdrawals − deposits − new balance, over the wallet's movements dated after the previous
 * count up to the new one (both mirrored transfers: plus — into the wallet). The first count is the opening balance.
 */
export function cashCount(input: { previous: { on: string; minor: string } | null; on: string; minor: string;
  movements: readonly { date: string; minor: string }[] }): CountResult {
  // The first count opens the wallet unless cash moved through it before: then it counts from zero.
  const previous = input.previous ?? (input.movements.some(row => row.date <= input.on) ? { on: "0000-01-01", minor: "0" } : null);
  if (!previous) return { opening: true, inMinor: "0", outMinor: "0", spentMinor: "0" };
  if (input.on <= previous.on) throw new CashError("conflict", "Новая сверка должна быть позже прежней.");
  let incoming = 0n;
  let outgoing = 0n;
  for (const row of input.movements) {
    if (row.date <= previous.on || row.date > input.on) continue;
    const value = BigInt(row.minor);
    if (value > 0n) incoming += value;
    else outgoing -= value;
  }
  const spent = BigInt(previous.minor) + incoming - outgoing - BigInt(input.minor);
  return { opening: false, inMinor: incoming.toString(), outMinor: outgoing.toString(), spentMinor: spent.toString() };
}

const text = (minor: bigint) => {
  const sign = minor < 0n ? "−" : "";
  const value = minor < 0n ? -minor : minor;
  return `${sign}${value / 100n},${String(value % 100n).padStart(2, "0")}`;
};

export type CashLine = { category: string | null; minor: string };
export type CashAllocation =
  | { kind: "none" }
  | { kind: "spent"; lines: CashLine[] }
  | { kind: "received"; minor: string; explanation: string };
export const maxCashLines = 20;

/**
 * The spent sum split over expense categories (default: one line «Без категории»); a negative difference is cash
 * received and needs the owner's explanation.
 */
export function cashAllocation(input: { spentMinor: string; lines: readonly CashLine[]; explanation?: string;
  categories: readonly Category[] }): CashAllocation {
  const spent = BigInt(input.spentMinor);
  if (spent === 0n) return { kind: "none" };
  if (spent < 0n) {
    const explanation = input.explanation?.trim() ?? "";
    if (!explanation) throw new CashError("invalid", "Остаток больше ожидаемого: поясните, откуда поступили наличные.");
    if (explanation.length > 200) throw new CashError("invalid", "Пояснение — до 200 знаков.");
    return { kind: "received", minor: (-spent).toString(), explanation };
  }
  if (!input.lines.length) return { kind: "spent", lines: [{ category: null, minor: spent.toString() }] };
  if (input.lines.length > maxCashLines) throw new CashError("invalid", `Строк разнесения — не больше ${maxCashLines}.`);
  let total = 0n;
  for (const line of input.lines) {
    if (!/^[1-9][0-9]{0,17}$/u.test(line.minor)) throw new CashError("invalid", "Сумма строки должна быть больше нуля.");
    total += BigInt(line.minor);
    if (line.category === null) continue;
    const category = input.categories.find(row => row.id === line.category);
    if (!category || category.type !== "expense") throw new CashError("invalid", "Наличные разносятся по категориям расходов.");
    if (category.hidden) throw new CashError("invalid", "Категория скрыта.");
  }
  if (total !== spent) throw new CashError("invalid", `Сумма строк ${text(total)} не равна потраченному ${text(spent)}.`);
  return { kind: "spent", lines: input.lines.map(line => ({ category: line.category, minor: line.minor })) };
}
