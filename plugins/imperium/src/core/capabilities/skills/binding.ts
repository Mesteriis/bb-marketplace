// `SkillBinding` (schema.md §3, R07-11) и сборка набора навыков профиля по таблице исходов P6A-03 (D468): первая подходящая
// строка побеждает, блокировка сильнее исключения. Имя и описание навыка — данные, прав они не дают.
import { z } from "zod";
import { findConflict, type SkillConflict } from "./conflicts.ts";
import { checkDelivery, type CatalogEntry, type DeliveryProblem } from "./delivery.ts";

const text = z.string().refine((s) => s.trim() !== "");

const SourceSchema = z.strictObject({
  kind: z.enum(["bb_registry", "bb_user", "bb_project", "provider", "plugin", "imperium_bundled", "snapshot"]),
  registration_id: text.optional(),
  registry_skill_id: text.optional(),
  plugin_id: text.optional(),
  provider: text.optional(),
  scope_label: text.optional(),
});

/** Неизвестное поле отклоняется: привязка не несёт ничего, чего схема не называет. */
export const SkillBindingSchema = z.strictObject({
  id: text,
  name: text,
  description: text,
  source: SourceSchema,
  tree_hash: z.string().regex(/^[0-9a-f]{64}$/),
  version: text,
  revision: text.optional(),
  mode: z.enum(["mandatory", "on_request"]),
  delivery: z.enum(["native_plugin_root", "snapshot_inline"]),
  providers_supported: z.array(text),
  scope: z.strictObject({ projects: z.union([z.literal("all"), z.array(text).min(1)]) }),
  depends_on: z.array(text),
  conflicts_with: z.array(text),
  allowed_tools: z.array(text),
  aux_files: z.array(z.strictObject({ path: text, hash: text, kind: z.enum(["reference", "script"]) })),
  snapshot_ref: text.optional(),
});
export type SkillBinding = z.infer<typeof SkillBindingSchema>;

/** Пункт `requested.skills` снимка (ADR-0010 §1). */
export interface RequestedSkill {
  readonly binding_id: string;
  readonly name: string;
  readonly tree_hash: string;
  readonly mode: SkillBinding["mode"];
  readonly delivery: SkillBinding["delivery"];
}

export type ExcludedSkill = { readonly binding_id: string } & DeliveryProblem;

export type SkillSetResult =
  | { readonly ok: true; readonly requested: { readonly skills: readonly RequestedSkill[] }; readonly excluded: readonly ExcludedSkill[] }
  | { readonly ok: false; readonly code: "invalid_binding"; readonly field: string }
  | { readonly ok: false; readonly code: "skill_conflict"; readonly conflict: SkillConflict }
  | ({ readonly ok: false; readonly code: "dependency_unsatisfied" } & UnmetDependency)
  | ({ readonly ok: false; readonly code: "SkillMissing"; readonly binding_id: string } & DeliveryProblem);

/** Привязка и зависимость из её `depends_on`, которой нет в наборе. */
export interface UnmetDependency {
  readonly binding_id: string;
  readonly dependency_id: string;
}

export interface SkillSetInput {
  /** Выбранные привязки, как пришли: каждая проверяется. */
  readonly selected: unknown;
  readonly catalog: readonly CatalogEntry[];
  /** Явное разрешение политики исключать недоступный навык `on_request`; только `true`. */
  readonly policy?: { readonly excludeUnavailable?: boolean };
}

/** Имя поля первого дефекта: `source.kind`, `scope.projects`, лишний ключ — вместе с путём. */
function fieldOf(issue: z.core.$ZodIssue): string {
  const extra = issue.code === "unrecognized_keys" ? issue.keys.slice(0, 1) : [];
  return [...issue.path, ...extra].map(String).join(".") || "binding";
}

function parseSelected(selected: unknown): { readonly bindings: SkillBinding[] } | { readonly field: string } {
  if (!Array.isArray(selected)) return { field: "selected" };
  const bindings: SkillBinding[] = [];
  for (const item of selected) {
    const parsed = SkillBindingSchema.safeParse(item);
    if (!parsed.success) return { field: fieldOf(parsed.error.issues[0] as z.core.$ZodIssue) };
    bindings.push(parsed.data);
  }
  return { bindings: bindings.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

const requestedOf = ({ id, name, tree_hash, mode, delivery }: SkillBinding): RequestedSkill => ({ binding_id: id, name, tree_hash, mode, delivery });

/** Первая пара по порядку привязок и их `depends_on`, чья зависимость не входит в `present`. */
function unmetDependency(bindings: readonly SkillBinding[], present: readonly SkillBinding[]): UnmetDependency | undefined {
  const ids = new Set(present.map((b) => b.id));
  for (const { id, depends_on } of bindings) {
    const missing = depends_on.find((dependency) => !ids.has(dependency));
    if (missing !== undefined) return { binding_id: id, dependency_id: missing };
  }
  return undefined;
}

/** Строки 3–6: обязательный недоступный блокирует всегда; `on_request` — без разрешения или при неизвестной причине. */
function placeSkills(bindings: readonly SkillBinding[], catalog: readonly CatalogEntry[], canExclude: boolean): SkillSetResult {
  const checked = bindings.map((binding) => ({ binding, check: checkDelivery(binding, catalog) }));
  const failed = checked.flatMap(({ binding, check }) => {
    if (check.ok) return [];
    const { ok: _ok, ...problem } = check;
    return [{ binding, problem: problem as DeliveryProblem }];
  });
  const blocking =
    failed.find((f) => f.binding.mode === "mandatory") ?? failed.find((f) => !canExclude || f.problem.reason === "unknown_reason");
  if (blocking) return { ok: false, code: "SkillMissing", binding_id: blocking.binding.id, ...blocking.problem };
  // Зависимость, исключённая по политике, неудовлетворена так же, как невыбранная (P6A-03b).
  const lost = unmetDependency(bindings, checked.filter((c) => c.check.ok).map((c) => c.binding));
  if (lost) return { ok: false, code: "dependency_unsatisfied", ...lost };
  return {
    ok: true,
    requested: { skills: checked.filter((c) => c.check.ok).map((c) => requestedOf(c.binding)) },
    excluded: failed.map((f) => ({ binding_id: f.binding.id, ...f.problem })),
  };
}

export function assembleSkillSet({ selected, catalog, policy }: SkillSetInput): SkillSetResult {
  const parsed = parseSelected(selected);
  if ("field" in parsed) return { ok: false, code: "invalid_binding", field: parsed.field };
  const conflict = findConflict(parsed.bindings);
  if (conflict) return { ok: false, code: "skill_conflict", conflict };
  // Конфликтов нет, значит повторы одного `id` одинаковы: каждая привязка учитывается один раз.
  const unique = parsed.bindings.filter((b, i) => b.id !== parsed.bindings[i - 1]?.id);
  const unmet = unmetDependency(unique, unique);
  if (unmet) return { ok: false, code: "dependency_unsatisfied", ...unmet };
  return placeSkills(unique, catalog, policy?.excludeUnavailable === true);
}
