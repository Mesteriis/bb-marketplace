// Устаревание пакетов при смене контракта и допуск попытки со stale-пакетом (P7-01, R14-04, A11).
import type { Bundle, BundleItem } from "./build.ts";

// Смена контракта: все ревизии, которые она заменяет (включая прежние цепочки), и новая ревизия.
export interface ContractChange {
  contractId: string;
  replacedRevIds: readonly string[];
  toRevId: string;
}

export interface MarkStaleResult {
  bundles: Bundle[];
  staleTaskIds: string[];
}

// Пакет затронут, если его ревизия контракта — заменённая и не равна toRevId, либо он содержит пункт контракта
// с этим id, чья version или hash — заменённая и не равна toRevId (даже если сам пакет уже на новой ревизии).
// toRevId среди заменённых не отменяет смену целиком (карточка P7-01c, T1149-r2). Входы не меняются.
function isAffected(bundle: Bundle, change: ContractChange): boolean {
  const replaced = new Set(change.replacedRevIds);
  const isStale = (rev: string | undefined): boolean => rev !== undefined && replaced.has(rev) && rev !== change.toRevId;
  if (isStale(bundle.contractRevId)) return true;
  return bundle.items.some(
    (item: BundleItem) =>
      item.kind === "contract" && item.id === change.contractId && (isStale(item.version) || isStale(item.hash)),
  );
}

export function markStale(bundles: readonly Bundle[], change: ContractChange): MarkStaleResult {
  const staleTaskIds: string[] = [];
  const next = bundles.map((bundle) => {
    if (!isAffected(bundle, change)) return bundle;
    if (!staleTaskIds.includes(bundle.taskId)) staleTaskIds.push(bundle.taskId);
    return { ...bundle, state: "stale" as const };
  });
  return { bundles: next, staleTaskIds };
}

export type AttemptStartDecision =
  | { decision: "start"; warnings: string[] }
  | { decision: "blocked"; code: "stale_bundle_unconfirmed" };

// Попытка со stale-пакетом не стартует без подтверждения владельца; с подтверждением идёт с предупреждением.
export function evaluateAttemptStart(bundle: Bundle, options: { acknowledgedStale: boolean }): AttemptStartDecision {
  if (bundle.state === "current") return { decision: "start", warnings: [] };
  if (!options.acknowledgedStale) return { decision: "blocked", code: "stale_bundle_unconfirmed" };
  return { decision: "start", warnings: ["stale_bundle"] };
}
