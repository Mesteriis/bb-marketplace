import { generalExpenseProject } from "../../../core/expenses/contracts.ts";
import type { ImportDatabase } from "../import.ts";

/** Where an expense may live: the general ledger or a project of the registry. Every write path asks the same. */
export function expensePlaceExists(db: ImportDatabase, projectId: string) {
  return projectId === generalExpenseProject
    || Boolean(db.prepare("SELECT 1 FROM ledger_registry_records WHERE kind='project' AND id=?").get(projectId));
}

export const missingPlaceMessage = "Проект не найден в реестре.";
