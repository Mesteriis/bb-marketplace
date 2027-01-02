// К-Q1 (T1575): встроенная редакция для сравнения и сохранения в редакторе. Чтения посев не запускают.
import type { ModelCatalog } from "../../ports/roster.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { withPinnedOwnerLive, type ModelFamily } from "./builtin-development.ts";
import { BUILTINS, isBuiltin, newestModel } from "./seed.ts";
import { readPipeline, readVersion, readVersionAuthor } from "./store.ts";
import type { ModelRef, PipelineDefinition, StageRole } from "./types.ts";

const SEEDER = "imperium";
const CLAUDE = "claude-code";

function familyOf({ provider_id, model_id }: ModelRef): ModelFamily | undefined {
  if (provider_id !== CLAUDE) return undefined;
  const found = /^(?:claude-)?(sonnet|opus|haiku)(?:-\d+(?:-\d{1,2})?(?:-\d{8})?)?(?:\[1m\])?$/.exec(model_id);
  return found?.[1] as ModelFamily | undefined;
}

const familyModel = (model_id: ModelFamily): ModelRef => ({ provider_id: CLAUDE, model_id });

/** Сохраняем модели посева, пока они доступны. Исчезнувшая заменяется доступной моделью той же семьи. */
export function readBuiltin(reader: SqlReader, id: string, catalog: ModelCatalog | null): PipelineDefinition | undefined {
  if (!isBuiltin(id)) return undefined;
  const row = reader.get<{ body_json: string }>(
    "SELECT body_json FROM pipeline_version WHERE pipeline_id = ? AND created_by = ? ORDER BY version DESC LIMIT 1", [id, SEEDER],
  );
  if (row === undefined) return undefined;
  const models = seededModels(JSON.parse(row.body_json) as PipelineDefinition);
  const required = seededModels(BUILTINS[id].build(familyModel).definition);
  if ([...required.keys()].some(family => !models.has(family))) return undefined;
  const available = catalog?.models.filter((model) => model.providerId === CLAUDE) ?? [];
  const definition = BUILTINS[id].build((family) => {
    const saved = models.get(family)!;
    if (available.some((model) => model.modelId === saved.model_id)) return saved;
    const replacement = newestModel(available, family);
    return replacement === undefined ? saved : { ...saved, model_id: replacement };
  }).definition;
  const head = id === "development" ? readPipeline(reader, id)?.head_version : undefined;
  const current = head === undefined ? undefined : readVersion(reader, id, head);
  return current ? withPinnedOwnerLive(definition, current) : definition;
}

function seededModels({ stages }: PipelineDefinition): ReadonlyMap<ModelFamily, ModelRef> {
  const models = new Map<ModelFamily, ModelRef>();
  for (const stage of stages) {
    if (stage.kind === "owner") continue;
    for (const { model } of [...stage.roles, ...stage.verify.filter((step) => step.kind === "agent")]) {
      const family = familyOf(model);
      if (family !== undefined && !models.has(family)) models.set(family, model);
    }
  }
  return models;
}

function signature({ stages, limits }: PipelineDefinition): string {
  const seat = <T extends StageRole>(entry: T): T => {
    const family = familyOf(entry.model);
    return family === undefined ? entry : { ...entry, model: familyModel(family) };
  };
  return canonicalJson({
    stages: stages.map((stage) => {
      if (stage.kind === "owner") {
        const { live: _, ...rest } = stage;
        return rest;
      }
      return {
      ...stage, roles: stage.roles.map(seat),
      verify: stage.verify.map((step) => step.kind === "agent" ? seat(step) : step),
      };
    }),
    limits,
  });
}

/** Сохранённое однажды встроенное тело остаётся известным и после следующих правок владельца. */
export function hasNewBuiltin(reader: SqlReader, id: string, version: number): boolean {
  if (!isBuiltin(id) || readVersionAuthor(reader, id, version) === SEEDER) return false;
  const current = signature(BUILTINS[id].build(familyModel).definition);
  const versions = reader.all<{ body_json: string }>("SELECT body_json FROM pipeline_version WHERE pipeline_id = ?", [id]);
  return !versions.some((row) => signature(JSON.parse(row.body_json) as PipelineDefinition) === current);
}
