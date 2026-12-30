// Политика модели профиля (schema.md §2 `model`, инвариант 7, R07/R27). Модель задаёт только профиль; ведомство её не
// меняет. Подмена недоступной модели запрещена: без подтверждённого fallback результат — `model_unavailable`.
import { z } from "zod";
import { ref } from "../domain/vocab.ts";
import { type Issue, type OrgResult, orgFail, orgOk } from "./profile.ts";

/** Каталог узла: что узел реально разрешает. Модели — ключи `provider:model_id`; алиасы сюда входят только если узел их разрешает. */
export interface NodeModelCatalog {
  readonly models: readonly string[];
  readonly reasoning_levels: readonly string[];
  readonly session_params: readonly string[];
  /** Закрытый словарь действий прав (P3B-02); передаётся извне, организация его не импортирует. */
  readonly permission_actions: readonly string[];
}

const FallbackSchema = z
  .object({
    provider_id: ref,
    model_id: ref,
    /** Замена без явного разрешения запрещена: значение всегда `true`. */
    requires_confirmation: z.literal(true),
    /** Подтверждение владельца. Без него fallback не применяется и не принимается при валидации. */
    confirmed: z.boolean(),
  })
  .strict();

export const ModelPolicySchema = z
  .object({
    provider_id: ref,
    model_id: ref,
    reasoning_level: ref.nullable().optional(),
    session_params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    fallbacks: z.array(FallbackSchema),
    dev_policy: ref.nullable().optional(),
  })
  .strict();
export type ModelPolicy = z.infer<typeof ModelPolicySchema>;

const modelKey = (provider: string, model: string): string => `${provider}:${model}`;
const isAvailable = (catalog: NodeModelCatalog, provider: string, model: string): boolean =>
  catalog.models.includes(modelKey(provider, model));

/**
 * Проверка политики против каталога узла. Пути относительны к секции модели. Модель вне каталога → `model_unavailable`
 * (проверка на целевом узле, не по общему названию). Fallback без подтверждения → ошибка с путём `fallbacks.<i>.confirmed`.
 */
export function validateModelPolicy(policy: ModelPolicy, catalog: NodeModelCatalog): Issue[] {
  const issues: Issue[] = [];
  if (!isAvailable(catalog, policy.provider_id, policy.model_id)) {
    issues.push({ path: "model_id", code: "model_unavailable", message: `Модель «${policy.model_id}» недоступна на узле.` });
  }
  if (policy.reasoning_level && !catalog.reasoning_levels.includes(policy.reasoning_level)) {
    issues.push({ path: "reasoning_level", code: "invalid", message: "Уровень reasoning не поддержан узлом." });
  }
  for (const key of Object.keys(policy.session_params)) {
    if (!catalog.session_params.includes(key)) {
      issues.push({ path: `session_params.${key}`, code: "invalid", message: "Параметр сессии не поддержан узлом." });
    }
  }
  policy.fallbacks.forEach((f, i) => {
    if (!f.confirmed) issues.push({ path: `fallbacks.${i}.confirmed`, code: "invalid", message: "Fallback требует подтверждения владельца." });
  });
  return issues;
}

export interface ResolvedModel {
  readonly provider_id: string;
  readonly model_id: string;
  readonly via: "primary" | "confirmed_fallback";
}

/**
 * Модель для запуска на узле. Основная доступна — она. Иначе — первый подтверждённый fallback, доступный на узле.
 * Иначе `model_unavailable`: другая модель не подставляется молча (инвариант 7, A31).
 */
export function resolveModel(policy: ModelPolicy, catalog: NodeModelCatalog): OrgResult<ResolvedModel> {
  if (isAvailable(catalog, policy.provider_id, policy.model_id)) {
    return orgOk({ provider_id: policy.provider_id, model_id: policy.model_id, via: "primary" });
  }
  const fallback = policy.fallbacks.find((f) => f.confirmed && isAvailable(catalog, f.provider_id, f.model_id));
  if (fallback) return orgOk({ provider_id: fallback.provider_id, model_id: fallback.model_id, via: "confirmed_fallback" });
  return orgFail("model_unavailable", `Модель «${policy.model_id}» недоступна на узле.`);
}
