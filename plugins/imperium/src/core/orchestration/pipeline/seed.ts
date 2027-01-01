// К1-seed (T1575): встроенные конвейеры и их роли появляются в хранилище сами. Заводится только отсутствующее: роль, правленую
// владельцем и архив посев не трогает. Структурное обновление знакомства сохраняет настройки владельца.
import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { defaultRoleToolset } from "../../domain/role-toolset-defaults.ts";
import { outsideTemplate, roleNameKey, type RightsTemplate } from "../../organization/role.ts";
import type { ModelCatalog, ModelChoice } from "../../ports/roster.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { appendEvent } from "../../storage/journal.ts";
import { BUILTIN_ROLE_AUTHOR, insertRole, isBuiltinRole, readRole, roleKeyTaken } from "../../storage/profiles.ts";
import { createRoleVersion, readRoleVersion, saveRoleVersion } from "../../storage/role-versions.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { DEVELOPMENT_ROLES, DEVELOPMENT_TITLE, developmentPipeline, withPinnedOwnerLive, type ModelFamily } from "./builtin-development.ts";
import { EXISTING_PROJECT_ROLES, EXISTING_PROJECT_TITLE, existingProjectPipeline } from "./builtin-existing-project.ts";
import { INTRODUCTION_SCHEME_STAGE, SCHEME_PIPELINE, SCHEME_ROLES, SCHEME_TITLE, projectSchemePipeline } from "./builtin-scheme.ts";
import { checkDefinition } from "./definition.ts";
import { NEW_PROJECT_ROLES, NEW_PROJECT_TITLE, newProjectPipeline } from "./builtin-new-project.ts";
import { readPipeline, readPipelines, readVersion, readVersionAuthor, saveVersion } from "./store.ts";
import type { ModelRef, Pipeline, PipelineDefinition } from "./types.ts";

export interface SeedInput {
  /** Каталог моделей узла; `null` — прочитать не удалось. */
  readonly catalog: ModelCatalog | null;
  /** Шаблоны ведомств и признак «действие выдаётся агентам» — те же, которыми проверяет `role.create`. */
  readonly templates: Readonly<Record<string, RightsTemplate>>;
  readonly grantable: (action: string) => boolean;
  readonly originNodeId: string;
  readonly now: number;
  readonly newId: () => string;
}

export type Seeded =
  | { readonly ok: true; readonly outcome: "installed" | "updated" | "current" | "owner_edited" | "archived" }
  | {
    readonly ok: false;
    readonly reason: "catalog_unavailable" | "rights_outside_template";
    /** Каких прав не даёт шаблон. */
    readonly missing?: readonly string[];
  };

/** От чьего имени записаны версии посева: всё прочее — правка владельца. */
const SEEDER = "imperium";
const PROVIDER = "claude-code";
const FAMILIES: readonly ModelFamily[] = ["sonnet", "opus", "haiku"];

export const BUILTINS = {
  development: {
    title: DEVELOPMENT_TITLE, roles: DEVELOPMENT_ROLES,
    build: (model: (family: ModelFamily) => ModelRef) => developmentPipeline(model),
  },
  "new-project": {
    title: NEW_PROJECT_TITLE, roles: NEW_PROJECT_ROLES,
    build: (model: (family: ModelFamily) => ModelRef) => newProjectPipeline(model),
  },
  "existing-project": { title: EXISTING_PROJECT_TITLE, roles: EXISTING_PROJECT_ROLES, build: existingProjectPipeline },
  [SCHEME_PIPELINE]: { title: SCHEME_TITLE, roles: SCHEME_ROLES, build: projectSchemePipeline },
} as const;
export type BuiltinId = keyof typeof BUILTINS;
type Builtin = (typeof BUILTINS)[BuiltinId];
export const BUILTIN_IDS: readonly BuiltinId[] = Object.keys(BUILTINS) as BuiltinId[];
export const isBuiltin = (id: string): id is BuiltinId => Object.hasOwn(BUILTINS, id);

/** `claude-sonnet-5-6` → 506; дата в конце имени и `[1m]` версией не считаются; псевдоним и другое имя — 0. */
function versionOf(modelId: string, family: ModelFamily): number {
  const found = new RegExp(`^claude-${family}-(\\d+)(?:-(\\d{1,2}))?(?:-\\d{8})?$`).exec(modelId.replace(/\[1m\]$/, ""));
  return found === null ? 0 : Number(found[1]) * 100 + Number(found[2] ?? 0);
}

/** Новейшая по числам версии (из равных — самое короткое имя, порядок списка не в счёт), иначе псевдоним семейства. */
export function newestModel(models: readonly ModelChoice[], family: ModelFamily): string | undefined {
  const [best] = models.map((one) => one.modelId).filter((id) => versionOf(id, family) > 0)
    .sort((a, b) => versionOf(b, family) - versionOf(a, family) || a.length - b.length);
  return best ?? models.find(({ modelId }) => modelId === family)?.modelId;
}

type Models = ReadonlyMap<ModelFamily, string>;
type Chosen = { readonly ok: true; readonly models: Models } | Extract<Seeded, { ok: false }>;

const claudeModels = (catalog: ModelCatalog): readonly ModelChoice[] =>
  catalog.unreadable.includes(PROVIDER) ? [] : catalog.models.filter(({ providerId }) => providerId === PROVIDER);

function chosen(catalog: ModelCatalog | null): Chosen {
  if (catalog === null) return { ok: false, reason: "catalog_unavailable" };
  if (catalog.unreadable.includes(PROVIDER) && !catalog.models.some(({ providerId }) => providerId === "codex")) {
    return { ok: false, reason: "catalog_unavailable" };
  }
  const own = claudeModels(catalog);
  return { ok: true, models: new Map(FAMILIES.map((family) => [family, newestModel(own, family) ?? family])) };
}

/** Пока семейства отсутствуют, посев повторяет чтение и может обновить встроенные версии. */
export function incompleteSeedCatalog(catalog: ModelCatalog): boolean {
  const own = claudeModels(catalog);
  return FAMILIES.some((family) => newestModel(own, family) === undefined);
}

/** Какими именами записаны семейства в прежней версии посева. */
function writtenModels({ stages }: PipelineDefinition): Models {
  const ids = stages.flatMap((stage) => (stage.kind === "owner" ? [] : [
    ...stage.roles.map((entry) => entry.model.model_id),
    ...stage.verify.flatMap((step) => (step.kind === "agent" ? [step.model.model_id] : [])),
  ]));
  return new Map(FAMILIES.flatMap((family) => {
    const own = ids.find((id) => id === family || versionOf(id, family) > 0);
    return own === undefined ? [] : [[family, own] as const];
  }));
}

/** Каждое семейство обновляется отдельно. К более старой модели, псевдониму или другому имени той же версии не откатываемся. */
function advanced(written: Models, found: Models): Models {
  return new Map(FAMILIES.map((family) => {
    const kept = written.get(family);
    const next = found.get(family)!;
    return [family, kept === undefined || versionOf(next, family) > versionOf(kept, family) ? next : kept];
  }));
}

function record(tx: Tx, input: SeedInput, action: string, entity: { readonly type: string; readonly id: string; readonly rev: number }): void {
  appendEvent(tx, {
    id: input.newId(), originNodeId: input.originNodeId, sourceTs: input.now, receivedTs: input.now, confidence: "observed",
    actor: { kind: "system", id: SEEDER }, action, correlationId: input.newId(), entityRefs: [entity], result: "ok", payload: {},
  });
}

/** Имя роли, свободное от чужих: занятое получает приписку конвейера, затем номер. */
function freeName(tx: Tx, name: string, title: string): string {
  const taken = (candidate: string) => roleKeyTaken(tx, roleNameKey(candidate));
  if (!taken(name)) return name;
  const own = `${name} · ${title}`;
  let candidate = own;
  for (let n = 2; taken(candidate); n += 1) candidate = `${own} ${n}`;
  return candidate;
}

function defaultRoleVersion(tx: Tx, input: SeedInput, id: string, fresh: boolean): void {
  const toolset = defaultRoleToolset(id);
  if (!toolset || !isBuiltinRole(tx, id)) return;
  const previous = readRoleVersion(tx, id)!;
  if (previous.version !== 1 || previous.strict !== undefined || previous.builtins !== undefined || previous.bridge !== undefined || previous.duties ||
    previous.instructions || previous.selected.skills.length || previous.selected.servers.length) return;
  const { strict, builtins, skills, servers, bridge } = toolset;
  const by = { at: input.now, by: SEEDER };
  const edit = { duties: "", instructions: "", strict, builtins, bridge, selected: { skills, servers }, toolsetOrigin: "default" as const };
  if (fresh) {
    const { hash: _hash, ...body } = previous;
    createRoleVersion(tx, { ...body, ...edit }, by);
  } else if (readRole(tx, id)?.rev === 1) {
    const current = saveRoleVersion(tx, previous, edit, by);
    record(tx, input, "role.toolset_defaulted", { type: "agent_role", id, rev: current.version });
  }
}

/** Отсутствующие роли; права каждой — внутри шаблона её ведомства, иначе не заводится ни одна. */
function seedRoles(tx: Tx, input: SeedInput, builtin: Pick<Builtin, "title"> & { readonly roles: readonly (typeof SPECIALIST_ROLE | Builtin["roles"][number])[] }): Extract<Seeded, { ok: false }> | undefined {
  const absent = builtin.roles.filter((role) => readRole(tx, role.id) === undefined);
  const outside = absent.flatMap((role) =>
    outsideTemplate(role.permissions, input.templates[role.department] ?? { base: [], denied: [] }, input.grantable));
  if (outside.length > 0) return { ok: false, reason: "rights_outside_template", missing: [...new Set(outside)].sort() };
  for (const role of absent) {
    const name = freeName(tx, role.name, builtin.title);
    insertRole(tx, { id: role.id, name, nameKey: roleNameKey(name), department: role.department, permissions: role.permissions }, { at: input.now, by: BUILTIN_ROLE_AUTHOR });
    defaultRoleVersion(tx, input, role.id, true);
    record(tx, input, "role.seeded", { type: "agent_role", id: role.id, rev: 1 });
  }
  return undefined;
}

/** Название нового конвейера, свободное от чужих. */
function freeTitle(tx: Tx, name: string): string {
  const taken = new Set(readPipelines(tx).map((one) => one.name.trim().toLowerCase()));
  const own = `${name} · встроенная`;
  let candidate = taken.has(name.toLowerCase()) ? own : name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${own} ${n}`;
  return candidate;
}

/** Конвейер, который посев не вправе менять: снятый в архив либо с версией не его. */
function kept(tx: Tx, pipeline: Pipeline): Extract<Seeded, { ok: true }> | undefined {
  if (pipeline.state === "archived") return { ok: true, outcome: "archived" };
  return readVersionAuthor(tx, pipeline.id, pipeline.head_version) === SEEDER ? undefined : { ok: true, outcome: "owner_edited" };
}

/** Записывает встроенную версию, если нынешняя голова не такая же. */
function publish(tx: Tx, input: SeedInput, builtin: Builtin, existing: Pipeline | undefined, found: Models): Seeded {
  const head = existing === undefined ? undefined : readVersion(tx, existing.id, existing.head_version)!;
  const models = head === undefined ? found : advanced(writtenModels(head), found);
  const built = builtin.build((family) => ({ provider_id: PROVIDER, model_id: models.get(family)! }));
  const definition = head === undefined || built.id !== "development" ? built.definition : withPinnedOwnerLive(built.definition, head);
  if (head !== undefined && same(head, definition)) return { ok: true, outcome: "current" };
  return publishVersion(tx, input, { ...built, definition }, existing, SEEDER);
}

function publishVersion(tx: Tx, input: SeedInput, built: ReturnType<Builtin["build"]>, existing: Pipeline | undefined, author: string): Seeded {
  const saved = saveVersion(tx, {
    id: built.id, name: existing?.name ?? freeTitle(tx, built.name), definition: built.definition, base_version: existing?.head_version ?? 0,
  }, { actor: author, now: input.now });
  // Имя свободно, а версия взята только что: отказ здесь — ошибка программы.
  if (!saved.ok) throw new Error(`pipeline_seed_${saved.code}`);
  record(tx, input, "pipeline.seeded", { type: "pipeline", id: built.id, rev: saved.version });
  return { ok: true, outcome: existing === undefined ? "installed" : "updated" };
}

function upgradeEditedIntroduction(tx: Tx, input: SeedInput, pipeline: Pipeline): Seeded | undefined {
  const head = readVersion(tx, pipeline.id, pipeline.head_version)!;
  if (head.stages.some(stage => stage.key === INTRODUCTION_SCHEME_STAGE)) return undefined;
  const sonnet = newestModel(claudeModels(input.catalog ?? { models: [], unreadable: [] }), "sonnet")
    ?? writtenModels(head).get("sonnet") ?? "sonnet";
  const built = existingProjectPipeline(() => ({ provider_id: PROVIDER, model_id: sonnet }));
  const previous = new Map(head.stages.map(stage => [stage.key, stage]));
  const definition = { stages: built.definition.stages.map(stage => previous.get(stage.key) ?? stage), limits: head.limits };
  if (!checkDefinition(definition, undefined, pipeline.id).ok) return undefined;
  const author = readVersionAuthor(tx, pipeline.id, pipeline.head_version)!;
  return seedRoles(tx, input, BUILTINS["existing-project"]) ?? publishVersion(tx, input, { ...built, definition }, pipeline, author);
}

/** Неполный каталог даёт заготовку конвейера. При отказе чтения без доступного каталога запись откладывается. */
export function seedBuiltin(tx: Tx, input: SeedInput, id: BuiltinId): Seeded {
  const builtin = BUILTINS[id];
  if (id === "development") for (const role of builtin.roles) defaultRoleVersion(tx, input, role.id, false);
  // Запасная роль не держит обычный посев, даже если её ведомство недоступно.
  if (id === "development") seedRoles(tx, input, { title: builtin.title, roles: [SPECIALIST_ROLE] });
  const existing = readPipeline(tx, id);
  const untouched = existing === undefined ? undefined : kept(tx, existing);
  if (id === "existing-project" && existing !== undefined && untouched?.outcome === "owner_edited") {
    const upgraded = upgradeEditedIntroduction(tx, input, existing);
    if (upgraded !== undefined) return upgraded;
  }
  if (untouched !== undefined) return seedRoles(tx, input, builtin) ?? untouched;
  const found = chosen(input.catalog);
  if (!found.ok) return found;
  return seedRoles(tx, input, builtin) ?? publish(tx, input, builtin, existing, found.models);
}

export const seedDevelopment = (tx: Tx, input: SeedInput): Seeded => seedBuiltin(tx, input, "development");

function same({ stages, limits }: PipelineDefinition, built: PipelineDefinition): boolean {
  return canonicalJson({ stages, limits }) === canonicalJson(built);
}
