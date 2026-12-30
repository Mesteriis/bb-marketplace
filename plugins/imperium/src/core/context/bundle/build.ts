// Сборка пакета контекста (P7-01, R14-01, R14-02, R14-05, ПТУ-8, проверка 4; карточка P7-01c).
import { CATEGORIES, fail, validateItem } from "./items.ts";
import type { Category, ContextError, ItemInput, Result, ValidItem } from "./items.ts";
import { computeManifestHash } from "./manifest-hash.ts";
import { secretPath } from "../sensitive/scan.ts";

// ПТУ-8: inline-часть пакета 16 КиБ; значение — настройка, не требование.
export const DEFAULT_INLINE_LIMIT_BYTES = 16 * 1024;

export interface BuildRequest {
  projectId: string;
  taskId: string;
  contractRevId: string;
  items: readonly ItemInput[];
  inlineLimitBytes?: number;
}

export interface BundleItem extends ValidItem {
  included: "inline" | "by_ref";
}

export interface ExcludedItem {
  id: string;
  reason: "stale_knowledge" | "other_project" | "source_excluded";
}

export interface Bundle {
  projectId: string;
  taskId: string;
  contractRevId: string;
  state: "current" | "stale";
  manifestHash: string;
  inlineBytes: number;
  items: BundleItem[];
  excluded: ExcludedItem[];
}

interface Collected {
  valid: ValidItem[];
  accepted: ValidItem[];
  excluded: ExcludedItem[];
}

const categoryRank = (c: Category): number => CATEGORIES.indexOf(c);
const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Порядок размещения не зависит от порядка входа: сначала категория, затем id.
function orderItems(items: readonly ValidItem[]): ValidItem[] {
  return [...items].sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || compareIds(a.id, b.id));
}

function exclusionReason(item: ValidItem, projectId: string): "stale_knowledge" | "other_project" | null {
  if (item.category === "knowledge" && item.knowledgeStatus === "stale") return "stale_knowledge";
  if (item.scope !== "shared" && item.scope !== projectId) return "other_project";
  return null;
}

// Каждый пункт входа проверяется; повтор id и отказ пункта отклоняют сборку.
// Исключение по знанию и проекту не отменяет проверку: исключённый пункт остаётся в valid для проверки резюме.
function collectItems(request: BuildRequest): Result<Collected> {
  const seen = new Set<string>();
  const valid: ValidItem[] = [];
  const accepted: ValidItem[] = [];
  const excluded: ExcludedItem[] = [];
  for (const raw of request.items) {
    const checked = validateItem(raw);
    if (!checked.ok) return checked;
    const item = checked.value;
    // Секретный путь отклоняет весь пакет раньше любого исключения, включая файлы-примеры (P7-08b).
    if (item.sourceUri !== undefined && secretPath(item.sourceUri)) return fail("secret_path", item.id);
    if (seen.has(item.id)) return fail("duplicate_id", item.id);
    seen.add(item.id);
    valid.push(item);
    const reason = exclusionReason(item, request.projectId);
    if (reason) excluded.push({ id: item.id, reason });
    else accepted.push(item);
  }
  return { ok: true, value: { valid, accepted, excluded } };
}

// Ошибки входа по всем пунктам, включая исключаемые: (а) цели резюме нет во входе — summary_without_source;
// (б) цель — резюме — summary_of_summary. Ошибка входа сильнее исключения (карточка P7-01c, порядок проверок).
function summaryEntryFault(valid: readonly ValidItem[]): ContextError | null {
  const byId = new Map(valid.map((item) => [item.id, item] as const));
  for (const item of valid) {
    if (item.kind !== "summary") continue;
    const target = byId.get(item.summarizes ?? "");
    if (target === undefined) return { code: "summary_without_source", id: item.id };
    if (target.kind === "summary") return { code: "summary_of_summary", id: item.id };
  }
  return null;
}

// Резюме, чей первоисточник исключён из пакета, исключается вместе с ним: сборка продолжается.
function dropSourcelessSummaries(accepted: readonly ValidItem[], excluded: ExcludedItem[]): ValidItem[] {
  const acceptedIds = new Set(accepted.map((item) => item.id));
  const kept: ValidItem[] = [];
  for (const item of accepted) {
    if (item.kind === "summary" && !acceptedIds.has(item.summarizes ?? "")) {
      excluded.push({ id: item.id, reason: "source_excluded" });
    } else {
      kept.push(item);
    }
  }
  return kept;
}

// Пункт inline, если помещается в оставшийся лимит по порядку; иначе by_ref (ссылка проверена в validateItem).
function placeInline(ordered: readonly ValidItem[], limit: number): { inlineIds: Set<string>; inlineBytes: number } {
  const inlineIds = new Set<string>();
  let inlineBytes = 0;
  for (const item of ordered) {
    if (inlineBytes + item.sizeBytes > limit) continue;
    inlineBytes += item.sizeBytes;
    inlineIds.add(item.id);
  }
  return { inlineIds, inlineBytes };
}

const isBlank = (v: string): boolean => v.trim().length === 0;

// Пустой пакет и пустые идентификаторы не собираются; лимит — положительное целое.
function requestIsValid(request: BuildRequest, limit: number): boolean {
  return (
    Number.isInteger(limit) &&
    limit > 0 &&
    !isBlank(request.projectId) &&
    !isBlank(request.taskId) &&
    !isBlank(request.contractRevId) &&
    request.items.length > 0
  );
}

export function buildBundle(request: BuildRequest): Result<Bundle> {
  const limit = request.inlineLimitBytes ?? DEFAULT_INLINE_LIMIT_BYTES;
  if (!requestIsValid(request, limit)) return fail("invalid_input");

  const collected = collectItems(request);
  if (!collected.ok) return collected;
  const { valid, accepted, excluded } = collected.value;

  const entryFault = summaryEntryFault(valid);
  if (entryFault) return { ok: false, error: entryFault };

  const ordered = orderItems(dropSourcelessSummaries(accepted, excluded));
  const { inlineIds, inlineBytes } = placeInline(ordered, limit);
  const items: BundleItem[] = ordered.map((item) => ({
    ...item,
    included: inlineIds.has(item.id) ? "inline" : "by_ref",
  }));

  return {
    ok: true,
    value: {
      projectId: request.projectId,
      taskId: request.taskId,
      contractRevId: request.contractRevId,
      state: "current",
      manifestHash: computeManifestHash(items),
      inlineBytes,
      items,
      excluded,
    },
  };
}
