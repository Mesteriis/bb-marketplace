// P3B-15: участок настроек состава и пуска (ADR-0007 п. 9): только связывание. Чтения пределов получателям пока не подаются —
// пуск (P3D-10) и проверка S1 (P7-14) не слиты. Перечень провайдеров для границы субъекта подаёт корень.
import type { OperationsContext } from "../adapters/bb/imperium-start.ts";
import { registerCatalogOperations } from "../core/application/ops/register.ts";
import { createTeamOperations } from "../core/application/team/team-limits-ops.ts";

export const teamSection = {
  section: "team",
  operations: ({ registerOperation }: OperationsContext) => registerCatalogOperations({ registerOperation }, createTeamOperations()),
};
