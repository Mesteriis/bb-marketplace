// «Взаиморасчёты не сверены»: while a discrepancy waits for the owner's correction, every consumer of the debt (the
// client's balance, «Кешфлоу», the forecast, «Обзор», the registry) warns; its figures stay those of the posted
// register. The count is the guard's (`checkSettlements`), recomputed only after a write to the database.
import type { ImportDatabase } from "../import.ts";
import { dataVersion } from "../data-version.ts";
import { pendingSettlements } from "./register.ts";

const remembered = new WeakMap<object, { version: string; pending: number }>();

/**
 * How many discrepancies wait for the owner; reads never write, so the database's version keys the memo — this
 * connection's writes and those another connection committed (tech audit 17).
 */
export function pendingCount(db: ImportDatabase) {
  const version = dataVersion(db);
  const memo = remembered.get(db);
  if (memo && memo.version === version) return memo.pending;
  const pending = pendingSettlements(db);
  remembered.set(db, { version, pending });
  return pending;
}

/** The warning text, or null when the register agrees with its documents. */
export function settlementWarning(db: ImportDatabase): string | null {
  try {
    const pending = pendingCount(db);
    return pending ? warningText(pending) : null;
  } catch {
    // The consumer's own figures still show: the warning says the register could not be checked.
    return "Взаиморасчёты не удалось сверить: регистр не прочитан — цифры могут быть неверны.";
  }
}

/** «1 расхождение», «3 расхождения», «5 расхождений» (11–14 — «расхождений»). */
export function discrepancies(count: number) {
  const tens = count % 100;
  const ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? "расхождений" : ones === 1 ? "расхождение" : ones >= 2 && ones <= 4 ? "расхождения" : "расхождений";
  return `${count} ${word}`;
}

export const warningText = (pending: number) =>
  `Взаиморасчёты не сверены: ${discrepancies(pending)} — цифры могут быть неверны. Исправление — в «Счета» → «Документы и взаиморасчёты».`;
