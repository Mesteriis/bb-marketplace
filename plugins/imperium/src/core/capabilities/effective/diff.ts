// Расхождения запрошенного и применённого (ADR-0010 §1; тяжесть — D556). Наблюдение прав не добавляет и применения не
// доказывает: видимый навык значит только то, что он виден.
import {
  IsolationSchema, readAnswer,
  type AppliedConfig, type DiffEntry, type DiffKind, type Isolation, type Observation, type Registrations, type RequestedConfig, type Severity,
} from "./ports.ts";
import type { RequestedSkill } from "../skills/binding.ts";

const entry = (kind: DiffKind, subject: string, severity: Severity, detail: string): DiffEntry => ({ kind, subject, severity, detail });

export function enforcementOf(isolation: Isolation | undefined): { readonly level: "advisory" | "enforced"; readonly evidence_ref: string | null } {
  const proven = isolation?.enforced === true && Boolean(isolation.evidence_ref);
  return { level: proven ? "enforced" : "advisory", evidence_ref: proven ? isolation.evidence_ref : null };
}

function modelDiff(requested: RequestedConfig, { model, provider }: AppliedConfig["thread"]): DiffEntry[] {
  const other = (seen: Observation<string>, wanted: string): boolean => seen.value !== null && seen.value !== wanted;
  if (other(model, requested.model.model_id) || other(provider, requested.model.provider_id)) {
    return [entry("mismatch", "model", "blocking", "В треде другая модель или другой провайдер.")];
  }
  const unknown = model.value === null || provider.value === null;
  return unknown ? [entry("unverified", "model", "warning", "Модель треда не прочитана.")] : [];
}

function skillDiff(skill: RequestedSkill, visible: AppliedConfig["visible_skills"]["value"], registration: string | undefined): DiffEntry[] {
  const subject = `skill:${skill.binding_id}`;
  const mandatory = skill.mode === "mandatory";
  if (visible === null) return [entry("unverified", subject, mandatory ? "warning" : "info", "Список видимых навыков не прочитан.")];
  const seen = visible.find((v) => v.id === registration);
  if (!seen) return [entry("missing", subject, mandatory ? "blocking" : "warning", "Навык не виден.")];
  // Виден, но содержимое не прочитано: это не совпадение.
  if (seen.tree_hash === undefined) return [entry("unverified", subject, mandatory ? "warning" : "info", "Содержимое видимого навыка не прочитано.")];
  return seen.tree_hash !== skill.tree_hash ? [entry("mismatch", subject, "warning", "Виден навык с другим содержимым.")] : [];
}

function skillsDiff(requested: RequestedConfig, visible: AppliedConfig["visible_skills"]["value"], registrations: Registrations): DiffEntry[] {
  const wanted = new Set(requested.skills.map((s) => registrations[s.binding_id]));
  return [
    ...requested.skills.flatMap((s) => skillDiff(s, visible, registrations[s.binding_id])),
    ...(visible ?? []).filter((v) => !wanted.has(v.id)).map((v) => entry("extra_ambient", `skill:${v.id}`, "warning", "Виден навык, который не выдавался.")),
  ];
}

function toolsDiff(requested: RequestedConfig, given: readonly string[] | undefined): DiffEntry[] {
  const expected = requested.mcp.grants.filter((g) => g.mode !== "deny").map((g) => `${g.binding_key}__${g.tool}`);
  if (given === undefined) {
    return [
      entry("unverified", "mcp_tools", "info", "Выданные инструменты не прочитаны."),
      ...expected.map((tool) => entry("unverified", `mcp_tool:${tool}`, "warning", "Выдача инструмента не подтверждена.")),
    ];
  }
  return [
    ...expected.filter((tool) => !given.includes(tool)).map((tool) => entry("missing", `mcp_tool:${tool}`, "blocking", "Разрешённый инструмент не выдан.")),
    ...given.filter((tool) => !expected.includes(tool)).map((tool) => entry("extra_ambient", `mcp_tool:${tool}`, "warning", "Выдан инструмент вне разрешений.")),
  ];
}

function deliveryDiff(wanted: string | null, given: string | null | undefined): DiffEntry[] {
  const other = wanted !== null && given !== undefined && given !== wanted;
  return other ? [entry("mismatch", "mcp_delivery", "warning", "Инструменты доставлены другим способом.")] : [];
}

function ambientDiff(items: readonly string[] | null): DiffEntry[] {
  if (items === null) return [entry("unverified", "ambient", "info", "Фон провайдера не прочитан.")];
  return items.map((name) => entry("extra_ambient", `ambient:${name}`, "info", "Фон провайдера."));
}

function enforcementDiff(required: RequestedConfig["enforcement_required"], isolation: Isolation | undefined): DiffEntry[] {
  if (required !== "enforced" || enforcementOf(isolation).level === "enforced") return [];
  return isolation?.enforced === false
    ? [entry("mismatch", "enforcement", "warning", "Требуемой изоляции нет.")]
    : [entry("unverified", "enforcement", "warning", "Изоляция не доказана.")];
}

/** Запрошенное, для которого канала измерения нет. */
const UNMEASURED = ["context_bundle", "environment", "instructions"];

function otherDiff(applied: AppliedConfig): DiffEntry[] {
  return [
    ...(applied.context_usage.value === null ? [entry("unverified", "context_usage", "info", "Расход контекста не измерен.")] : []),
    ...UNMEASURED.map((subject) => entry("unverified", subject, "info", "Канала измерения нет.")),
  ];
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `isolation` — ответ проверки изоляции после старта; расхождения упорядочены по `subject`, затем по `kind`. */
export function diffOf(requested: RequestedConfig, applied: AppliedConfig, registrations: Registrations, isolation?: unknown): DiffEntry[] {
  const own = applied.imperium_contributions.value;
  return [
    ...modelDiff(requested, applied.thread),
    ...skillsDiff(requested, applied.visible_skills.value, registrations),
    ...toolsDiff(requested, own?.tools),
    ...deliveryDiff(requested.mcp.delivery, own?.mcp_delivery),
    ...ambientDiff(applied.ambient.value),
    ...enforcementDiff(requested.enforcement_required, readAnswer(IsolationSchema, isolation)),
    ...otherDiff(applied),
  ].sort((a, b) => byText(a.subject, b.subject) || byText(a.kind, b.kind));
}
