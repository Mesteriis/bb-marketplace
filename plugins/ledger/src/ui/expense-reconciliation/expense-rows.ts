import { currencyPlaces } from "../../core/money.ts";
import type { Expense, Original } from "../../core/expenses/contracts.ts";
import type { CompensationTotal, ExpenseLedgerRow } from "../../core/expenses/marks-contract.ts";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export const expenseCategories: Record<Expense["category"], string> = {
  equipment: "Оборудование",
  accountant: "Бухгалтер",
  tax: "Налоги",
  ai_subscription: "Подписка на ИИ",
  other: "Прочее",
};

/** What the row offers, by its compensation state and whether a confirmed calculation holds it. */
export type RowAction = "request" | "settle" | "revert" | "edit";
export type Client = { id: string; name: string };

export interface ExpenseRow {
  id: string;
  source: ExpenseLedgerRow;
  date: string;
  supplier: string;
  basis: string;
  minor: string;
  currency: string;
  amount: string;
  /** «IVA 21 %: 21,00 € с базы 100,00 €» for an expense with IVA, otherwise empty. */
  vat: string;
  /** «Потрачено»: always, with «выписка» when a statement debit is linked. */
  spent: "✓" | "✓ выписка";
  /** «Инвойс»: any original of the expense; the first one opens. */
  invoice: boolean;
  original?: Original;
  compensation: { state: ExpenseLedgerRow["compensation"]["state"]; label: string; client: string; tone?: "success" | "warning"; note?: string };
  actions: RowAction[];
}

const money = (minor: string, currency: string) => amount(minor, currency, currencyPlaces(currency));
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

function compensationCell(row: ExpenseLedgerRow, clients: readonly Client[]): ExpenseRow["compensation"] {
  const mark = row.compensation;
  if (mark.state === "none") return { state: "none", label: "Не нужна", client: "" };
  const client = clients.find(item => item.id === mark.clientId)?.name ?? mark.clientId;
  switch (mark.state) {
    case "due": return { state: "due", label: "К компенсации", client, tone: "warning" };
    case "invoiced": return { state: "invoiced", label: `В счёте за ${lower(monthTitle(mark.invoice.month))}`, client };
    case "settled": return { state: "settled", label: `Компенсировано ${formatDay(mark.settledOn)}`, client, tone: "success",
      ...mark.automatic ? { note: "оплата счёта по сверке" } : {} };
  }
}

function actionsOf(row: ExpenseLedgerRow): RowAction[] {
  const mark = row.compensation;
  const state: RowAction[] = mark.state === "none" ? ["request"]
    : mark.state === "due" ? ["settle", "revert"]
      : mark.state === "invoiced" ? ["settle"]
        : mark.automatic ? [] : ["revert"];
  return row.locked ? state : [...state, "edit"];
}

/**
 * The table: the chosen tab («all», the general ledger or a project) and either the month's expenses or, with the
 * «К компенсации» filter, every expense still waiting for its client's money, newest first.
 */
export function ledgerRows({ rows, tab, dueOnly, month, clients }: {
  rows: readonly ExpenseLedgerRow[]; tab: string; dueOnly: boolean; month: string; clients: readonly Client[];
}): ExpenseRow[] {
  return rows
    .filter(row => tab === "all" || row.expense.projectId === tab)
    .filter(row => dueOnly
      ? row.compensation.state === "due" || row.compensation.state === "invoiced"
      : row.expense.date.startsWith(`${month}-`))
    .sort((a, b) => b.expense.date.localeCompare(a.expense.date) || a.expense.supplier.localeCompare(b.expense.supplier, "ru"))
    .map(row => ({
      id: row.expense.id, source: row, date: formatDay(row.expense.date), supplier: row.expense.supplier, basis: row.expense.basis,
      minor: row.expense.minor, currency: row.expense.currency, amount: money(row.expense.minor, row.expense.currency),
      vat: row.expense.vat ? `IVA ${row.expense.vat.rate} %: ${money(row.expense.vat.vatMinor, row.expense.currency)} с базы ${
        money(row.expense.vat.baseMinor, row.expense.currency)}` : "",
      spent: row.spent ? "✓ выписка" : "✓", invoice: row.originals.length > 0,
      ...row.originals[0] ? { original: row.originals[0] } : {},
      compensation: compensationCell(row, clients), actions: actionsOf(row),
    }));
}

/** «К компенсации <клиент>: … · Компенсировано в <год>: …» per client; currencies listed apart, never summed. */
export function compensationLines(totals: readonly CompensationTotal[], clients: readonly Client[], year: number) {
  const byClient = new Map<string, CompensationTotal[]>();
  for (const row of totals) byClient.set(row.clientId, [...byClient.get(row.clientId) ?? [], row]);
  return [...byClient].map(([clientId, values]) => {
    const name = clients.find(item => item.id === clientId)?.name ?? clientId;
    const list = (pick: (row: CompensationTotal) => string) => {
      const shown = values.filter(row => pick(row) !== "0");
      return (shown.length ? shown : values.slice(0, 1)).map(row => money(shown.length ? pick(row) : "0", row.currency)).join(", ");
    };
    return `К компенсации ${name}: ${list(row => row.dueMinor)} · Компенсировано в ${year}: ${list(row => row.settledMinor)}`;
  });
}

/** The form's «Компенсирует клиент» choices: the context's clients plus the expense's own client if it is another one. */
export function clientOptions(clients: readonly Client[], current: string | undefined, names: readonly Client[]): Client[] {
  if (!current || clients.some(client => client.id === current)) return [...clients];
  return [...clients, names.find(client => client.id === current) ?? { id: current, name: current }];
}

/** What the form sends about the client: nothing when unchanged, null to withdraw, the id to mark. */
export function clientChange(initial: string | undefined, chosen: string): string | null | undefined {
  if ((initial ?? "") === chosen) return undefined;
  return chosen || null;
}

/** The shown rows' total per currency, the larger sum first; currencies are never added together. */
export function expenseTotals(rows: readonly Pick<ExpenseRow, "minor" | "currency">[]) {
  const sums = new Map<string, bigint>();
  for (const row of rows) sums.set(row.currency, (sums.get(row.currency) ?? 0n) + BigInt(row.minor));
  return [...sums].sort(([, a], [, b]) => (b > a ? 1 : b < a ? -1 : 0)).map(([currency, minor]) => money(minor.toString(), currency));
}

const monthsIn = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

/** The month a saved expense belongs to and the notice, when it is not the month the table shows. */
export function savedMonth(date: string, shown: string) {
  const month = date.slice(0, 7);
  if (month === shown) return undefined;
  return { month, notice: `Расход сохранён в ${monthsIn[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}.` };
}

export const romanQuarter = ["I", "II", "III", "IV"];
/** What the owner reads on an expense whose invoice a filed 303 claimed a deduction for (review 3, finding 2). */
export function filedNotice(filedIn: { year: number; quarter: number; deducted: boolean; certain?: boolean }) {
  const name = `${romanQuarter[filedIn.quarter - 1]} квартал ${filedIn.year}`;
  const tail = "Если вычет по счёту вырос, остаток учитывается в следующем незафиксированном квартале (ст. 99.Tres LIVA, в течение четырёх лет); "
    + "уменьшение: поправка следующим периодом или complementaria — решение владельца.";
  return filedIn.certain === false
    ? `Счёт в составе 303 за ${name}, который Ledger зафиксировал не по поданной форме, — сверьте с ней. Дата получения, доля и другие правки IVA сохраняются как сведения. ${tail}`
    : `Счёт в поданной 303 за ${name}, вычет заявлен там: дата получения, доля и другие правки IVA сохраняются как сведения. ${tail}`;
}
