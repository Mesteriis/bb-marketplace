// Запись каталога и проверка «можно ли доставить привязку» (ADR-0010 §3, D469). Привязка находится по `registration_id`
// и `tree_hash`, а не по имени. Всё, что не подтверждено записью каталога, не доставляется.
import type { SkillBinding } from "./binding.ts";

/** Причины «содержимое недоступно»: перечень закрыт (D469). */
export const UNAVAILABLE_REASONS = ["list_truncated", "too_many_files", "file_truncated", "not_text", "read_failed"] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export interface CatalogSource {
  readonly id: string;
  readonly name: string;
}

export interface CatalogFile {
  readonly path: string;
  /** `script` только отображается: автоматически не исполняется. */
  readonly kind: "reference" | "script";
}

/** Записи с одинаковыми байтами схлопнуты: один хэш, все источники. Без полного содержимого хэша нет. */
export type CatalogEntry =
  | { readonly tree_hash: string; readonly sources: readonly CatalogSource[]; readonly files: readonly CatalogFile[] }
  | { readonly unavailable: UnavailableReason; readonly sources: readonly CatalogSource[] };

export type DeliveryProblem =
  | { readonly reason: "not_in_catalog" | "tree_hash_mismatch" | "not_bundled" | "unknown_reason" }
  | { readonly reason: "content_unavailable"; readonly content: UnavailableReason };

export type DeliveryCheck = { readonly ok: true; readonly delivery: SkillBinding["delivery"] } | ({ readonly ok: false } & DeliveryProblem);

function recordProblem(record: CatalogEntry, treeHash: string): DeliveryProblem | undefined {
  if ("unavailable" in record) {
    const known = UNAVAILABLE_REASONS.includes(record.unavailable);
    return known ? { reason: "content_unavailable", content: record.unavailable } : { reason: "unknown_reason" };
  }
  return record.tree_hash === treeHash ? undefined : { reason: "tree_hash_mismatch" };
}

/**
 * `native_plugin_root` — только своя копия Империума (`imperium_bundled`): поставщик, из которого навык поглощён, не
 * спрашивается, его исчезновение доставку не ломает. Все записи регистрации должны быть доступны и совпадать.
 */
export function checkDelivery(binding: SkillBinding, catalog: readonly CatalogEntry[]): DeliveryCheck {
  if (binding.delivery === "native_plugin_root" && binding.source.kind !== "imperium_bundled") return { ok: false, reason: "not_bundled" };
  const records = catalog.filter((record) => record.sources.some((s) => s.id === binding.source.registration_id));
  if (records.length === 0) return { ok: false, reason: "not_in_catalog" };
  const problems = records.flatMap((record) => recordProblem(record, binding.tree_hash) ?? []);
  const problem = problems.find((p) => p.reason === "unknown_reason") ?? problems[0];
  return problem ? { ok: false, ...problem } : { ok: true, delivery: binding.delivery };
}
