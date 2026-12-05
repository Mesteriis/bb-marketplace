// The legal status of a change decides what Ledger may do with it (the owner's table of 04.12.2026): a bill only
// informs, a published norm gets an impact estimate, a norm in force a new rule version, a repealed one the end of a
// version. An action not matching the status is not offered and is refused by the RPC.
import type { FindingState, LegalState, LegalStatus } from "./model.ts";

const order: Record<LegalStatus, number> = { bill: 0, approved_unpublished: 1, published: 2, in_force: 3, repealed_or_replaced: 4 };

export const statusLabels: Record<LegalStatus, string> = {
  bill: "законопроект", approved_unpublished: "принят, не опубликован", published: "опубликован, ещё не действует",
  in_force: "вступил в силу", repealed_or_replaced: "отменён или заменён",
};

export const legalText = (legal: LegalState) => legal.status === "in_force" && legal.provisional ? "вступил в силу (временно)" : statusLabels[legal.status];

/** Forward only, skips allowed; a provisional norm in force may become final (convalidación). */
export function canTransition(from: LegalState, to: LegalState) {
  if (order[to.status] > order[from.status]) return true;
  return from.status === "in_force" && to.status === "in_force" && from.provisional && !to.provisional;
}

/** How a rule of the catalog changes: a version of data (thresholds), a change of the calculation code, or not coded at
 * all (taken from the operations) — then the radar only informs. */
export type RulePath = "versioned" | "code" | "info";

export type RadarAction = "acknowledge" | "assess_impact" | "create_rule_version" | "finalize_rule_version" | "end_rule_version"
  | "needs_code_change" | "dismiss" | "snooze";

export const actionLabels: Record<RadarAction, string> = {
  acknowledge: "Принять к сведению", assess_impact: "Показать влияние", create_rule_version: "Создать версию правила",
  finalize_rule_version: "Окончательная версия", end_rule_version: "Окончание версии", needs_code_change: "Нужна правка расчёта",
  dismiss: "Отклонить", snooze: "Отложить",
};

/** The versions a finding made, by role, that are not ended. */
export type ActiveVersions = readonly ("created" | "provisional" | "final")[];

/** The owner's actions by legal status, rule path and the versions already made from the finding: one version from a
 * norm in force (temporary if provisional), a final one after convalidación, the end of the versions after a repeal. */
export function actionsFor(legal: LegalState, path: RulePath, state: FindingState, active: ActiveVersions = []): RadarAction[] {
  const rest: RadarAction[] = ["dismiss", "snooze"];
  if (path === "info") return ["acknowledge", ...rest];
  switch (legal.status) {
    case "bill":
    case "approved_unpublished":
      return ["acknowledge", ...rest];
    case "published":
      return [...(path === "versioned" ? ["assess_impact" as const] : []), "acknowledge", ...rest];
    case "in_force":
    case "repealed_or_replaced": {
      if (path === "code") return state === "needs_code_change" ? rest : ["needs_code_change", ...rest];
      if (legal.status === "repealed_or_replaced") {
        if (active.length) return ["end_rule_version", ...rest];
        return state === "needs_code_change" ? rest : ["needs_code_change", ...rest];
      }
      if (!active.length) return ["create_rule_version", ...rest];
      if (!legal.provisional && active.includes("provisional") && !active.includes("final") && !active.includes("created")) {
        return ["finalize_rule_version", ...rest];
      }
      return rest;
    }
  }
}

export function modeOf(legal: LegalState) {
  switch (legal.status) {
    case "bill": return "К сведению";
    case "approved_unpublished": return "Наблюдение";
    case "published": return "Оценка влияния";
    case "in_force": return legal.provisional ? "Новая версия правила (временная)" : "Новая версия правила";
    case "repealed_or_replaced": return "Прекращение версии";
  }
}
