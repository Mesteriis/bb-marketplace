import { z } from "zod";
import { expense, original, maxOriginalBytes, type Expense, type Original } from "../../../core/expenses/contracts.ts";
import type { Compensation } from "../../../ui/expense-reconciliation/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import type { OperationCall } from "./session.ts";

const fileResponse = z.strictObject({
  original,
  contentBase64: z.base64().min(4).max(4 * Math.ceil(maxOriginalBytes / 3)),
});

async function pages<T extends { id: string }>(read: (after?: string) => Promise<T[]>) {
  const rows: T[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await read(after);
    rows.push(...page);
    if (page.length < 100) return rows;
    const next = page[99].id;
    if (next === after) throw new LedgerClientError("invalid_response");
    after = next;
  }
}

export function createExpenseReads(call: OperationCall, projectId: string) {
  const read = <T>(method: string, input: object = {}) => call<T>("expenses", method, { ...input, projectId });
  const forExpenses = async <T>(expenses: readonly Expense[], load: (expenseId: string) => Promise<T[]>) => {
    const rows: T[] = [];
    for (const { id } of expenses) rows.push(...await load(id));
    return rows;
  };

  return {
    read,
    expenses: () => pages(async after => expense.array().parse(await read("expense_list", { after }))),
    compensations: (expenses: readonly Expense[]) => forExpenses(expenses,
      expenseId => read<Compensation[]>("expenses.compensations", { expenseId })),
    originals: (expenses: readonly Expense[]) => forExpenses(expenses,
      expenseId => pages(async after => original.array().parse(await read("expense_original_list", { expenseId, after })))),
  };
}

export async function downloadOriginal(
  reads: ReturnType<typeof createExpenseReads>, selected: Original, assertActive: () => void,
) {
  const file = fileResponse.parse(await reads.read("expense_original_get", { expenseId: selected.expenseId, originalId: selected.id }));
  const metadata = file.original;
  const bytes = Uint8Array.from(atob(file.contentBase64), character => character.charCodeAt(0));
  if (metadata.id !== selected.id || metadata.expenseId !== selected.expenseId || metadata.projectId !== selected.projectId
    || metadata.sha256 !== selected.sha256 || bytes.length !== metadata.size) throw new LedgerClientError("invalid_response");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if ([...digest].map(byte => byte.toString(16).padStart(2, "0")).join("") !== metadata.sha256) {
    throw new LedgerClientError("invalid_response");
  }
  assertActive();
  const url = URL.createObjectURL(new Blob([bytes], { type: metadata.format }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = metadata.name;
    link.rel = "noopener noreferrer";
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
