// Preflight до старта (ADR-0010 §2): чистая функция, проверки идут в порядке таблицы карточки P6A-04, возвращается первая
// причина. Отказ не создаёт ни попытки, ни снимка: функция ничего не пишет.
import { assembleSkillSet, type ExcludedSkill, type SkillSetResult } from "../skills/binding.ts";
import type { AgentProfileRevision } from "../../organization/revision.ts";
import { assembleRequested, deliveryOf, grantsOf, hasUndecidedAction, splitPermissions, type RemovedPermission } from "./assemble.ts";
import {
  IsolationSchema, PREFLIGHT_SOURCES, readAnswer,
  type PreflightFacts, type PreflightSources, type Registrations, type RequestedConfig,
} from "./ports.ts";

type SkillRefusal = Extract<SkillSetResult, { ok: false }>;
type OtherCode =
  | "preflight_unverified" | "ModelUnavailable" | "model_unavailable" | "mcp_unavailable" | "permission_denied"
  | "bundle_unavailable" | "capacity_unavailable" | "enforcement_unavailable";

/** Имя источника в отказе: ключ `PREFLIGHT_SOURCES` либо `isolation`. Перечень закрыт, текста хоста в нём нет. */
export type PreflightSource = keyof typeof PREFLIGHT_SOURCES | "isolation";

export type PreflightRefusal =
  | { readonly ok: false; readonly code: "preflight_unverified"; readonly missing: readonly PreflightSource[] }
  | { readonly ok: false; readonly code: Exclude<OtherCode, "preflight_unverified"> }
  | SkillRefusal
  | { readonly ok: false; readonly code: "SkillMissing"; readonly binding_id: string; readonly reason: "no_binding" };

export interface PreflightReady {
  readonly ok: true;
  readonly requested: RequestedConfig;
  readonly registrations: Registrations;
  readonly excluded: readonly ExcludedSkill[];
  readonly removed_permissions: readonly RemovedPermission[];
}

const refuse = (code: Exclude<OtherCode, "preflight_unverified">): PreflightRefusal => ({ ok: false, code });

type Read = { readonly facts: PreflightFacts } | { readonly missing: readonly PreflightSource[] };

/** Решения по действию и способа доставки при непустых разрешениях не хватает и тогда, когда источник ответил. */
function incomplete(revision: AgentProfileRevision, facts: Partial<PreflightFacts>): readonly PreflightSource[] {
  const mcp = facts.mcp !== undefined && revision.mcp.grants.length > 0 && deliveryOf(revision, facts.mcp.delivery) === null;
  const actions = facts.actions !== undefined && hasUndecidedAction(revision, facts.actions);
  return [...(mcp ? ["mcp" as const] : []), ...(actions ? ["actions" as const] : [])];
}

/** Все обязательные ответы либо перечень всех недостающих, в порядке `PREFLIGHT_SOURCES`, затем изоляция. */
function readFacts(revision: AgentProfileRevision, sources: PreflightSources): Read {
  const names = Object.keys(PREFLIGHT_SOURCES) as (keyof typeof PREFLIGHT_SOURCES)[];
  const facts = Object.fromEntries(names.map((name) => [name, readAnswer<unknown>(PREFLIGHT_SOURCES[name], sources[name])])) as Record<string, unknown>;
  facts.isolation = readAnswer(IsolationSchema, sources.isolation);
  const short = new Set<PreflightSource>([...names.filter((name) => facts[name] === undefined), ...incomplete(revision, facts as Partial<PreflightFacts>)]);
  if (revision.isolation.requires_enforced && facts.isolation === undefined) short.add("isolation");
  return short.size === 0 ? { facts: facts as PreflightFacts } : { missing: [...names, "isolation" as const].filter((name) => short.has(name)) };
}

function modelRefusal(revision: AgentProfileRevision, facts: PreflightFacts): PreflightRefusal | undefined {
  // Только основная модель: подтверждённая запасная здесь не подставляется.
  if (!facts.models.includes(revision.model.model_id)) return refuse("ModelUnavailable");
  return facts.executablePresent ? undefined : refuse("model_unavailable");
}

interface SkillsReady {
  readonly set: Extract<SkillSetResult, { ok: true }>;
  readonly registrations: Registrations;
}

const idOf = (record: unknown): unknown => (record as { id?: unknown } | null)?.id;

function skillSet(revision: AgentProfileRevision, facts: PreflightFacts, canExclude: boolean): SkillsReady | PreflightRefusal {
  const selected = facts.bindings.filter((b) => revision.skills.includes(idOf(b) as string));
  // Без записи обязательность навыка неизвестна, поэтому отказ для любой ссылки.
  const orphan = revision.skills.find((ref) => !selected.some((b) => idOf(b) === ref));
  if (orphan !== undefined) return { ok: false, code: "SkillMissing", binding_id: orphan, reason: "no_binding" };
  const set = assembleSkillSet({ selected, catalog: facts.catalog, policy: { excludeUnavailable: canExclude } });
  if (!set.ok) return set;
  // Сборка прошла, значит каждая запись проверена схемой привязки.
  // Доставка подтверждена по записи каталога, поэтому идентификатор регистрации есть у каждой привязки набора.
  const registrations = Object.fromEntries((selected as { id: string; source: { registration_id: string } }[]).map((b) => [b.id, b.source.registration_id]));
  return { set, registrations };
}

const mcpHealthy = (revision: AgentProfileRevision, facts: PreflightFacts): boolean => {
  const delivery = deliveryOf(revision, facts.mcp.delivery);
  const contradicts = delivery !== null && revision.delivery.mcp !== "either" && delivery !== revision.delivery.mcp;
  return !contradicts && grantsOf(revision, facts).every((g) => g !== undefined && g.healthy && g.observed_schema_hash === g.schema_hash);
};

const isolationProven = (facts: PreflightFacts): boolean => facts.isolation?.enforced === true && Boolean(facts.isolation.evidence_ref);

/** Строки 5–9 таблицы после навыков. */
function hostRefusal(revision: AgentProfileRevision, facts: PreflightFacts): PreflightRefusal | undefined {
  if (!mcpHealthy(revision, facts)) return refuse("mcp_unavailable");
  if (!facts.launch.allowed) return refuse("permission_denied");
  if (!facts.bundle.available) return refuse("bundle_unavailable");
  if (!facts.capacity) return refuse("capacity_unavailable");
  return revision.isolation.requires_enforced && !isolationProven(facts) ? refuse("enforcement_unavailable") : undefined;
}

export function preflight(revision: AgentProfileRevision, sources: PreflightSources): PreflightReady | PreflightRefusal {
  const read = readFacts(revision, sources);
  if ("missing" in read) return { ok: false, code: "preflight_unverified", missing: read.missing };
  const { facts } = read;
  const noModel = modelRefusal(revision, facts);
  if (noModel) return noModel;
  const skills = skillSet(revision, facts, sources.excludeUnavailable === true);
  if (!("set" in skills)) return skills;
  const refusal = hostRefusal(revision, facts);
  if (refusal) return refusal;
  const { permissions, removed } = splitPermissions(revision, facts.actions);
  const bundle = facts.bundle as Extract<PreflightFacts["bundle"], { available: true }>;
  return {
    ok: true,
    requested: assembleRequested({ revision, facts, skills: skills.set.requested.skills, permissions, bundleHash: bundle.hash }),
    registrations: skills.registrations,
    excluded: skills.set.excluded,
    removed_permissions: removed,
  };
}
