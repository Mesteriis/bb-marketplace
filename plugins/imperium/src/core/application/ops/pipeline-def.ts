// К10 (T1575): операции владельца над конвейерами — создать, сохранить новой версией, копировать, убрать в архив.
// Проверка версии и записи — в `orchestration/pipeline`; сюда они приходят функциями (соседние модули `application` не
// импортирует). Команда шлёт поля `snake_case`, версия хранит их в своих именах — перевод здесь.
import { z } from "zod";
import type { ModelCatalog } from "../../ports/roster.ts";
import { listRoles } from "../../storage/profiles.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import type { ErrorParams } from "../result.ts";
import { reject } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import { nonEmpty, parsePayload } from "./shared.ts";

interface Stamp {
  readonly actor: string;
  readonly now: number;
}

type Saved =
  | { readonly ok: true; readonly version: number }
  | { readonly ok: false; readonly code: "pipeline_invalid"; readonly issues: readonly object[] }
  | { readonly ok: false; readonly code: "version_conflict" | "name_taken" | "pipeline_archived" };

interface Known {
  readonly roles: readonly string[];
  readonly models: readonly { readonly provider_id: string; readonly model_id: string }[] | null;
}

/** Функции хранилища конвейера, которыми пользуются операции. */
export interface PipelineRules {
  save(tx: Tx, input: { id: string; name: string; definition: never; base_version: number; known?: Known }, by: Stamp): Saved;
  pipeline(reader: SqlReader, id: string): { readonly state: string; readonly head_version: number } | undefined;
  version(reader: SqlReader, id: string, version: number): { readonly stages: unknown; readonly limits: unknown } | undefined;
  openRuns(reader: SqlReader, id: string): number;
  archive(tx: Tx, id: string, by: Stamp): void;
}

export interface PipelineDefDeps {
  readonly rules: PipelineRules;
  /** Ячейка каталога моделей на время своей команды; нет — модели не сверяются. */
  readonly catalog: () => ModelCatalog | undefined;
}

const name80 = z.string().trim().min(1).max(80);
/** Здесь только форма: поля и пределы называет проверка версии, с адресом в стадии. */
const loose = z.record(z.string(), z.unknown());
const Body = { name: name80, stages: z.array(loose).max(50), limits: loose };
const Create = z.strictObject(Body);
const Save = z.strictObject({ pipeline_id: nonEmpty, base_version: z.number().int().min(1), ...Body });
const Copy = z.strictObject({ pipeline_id: nonEmpty, name: name80 });
const Archive = z.strictObject({ pipeline_id: nonEmpty });

const STORED: Readonly<Record<string, string>> = {
  permission_mode: "permissionMode", wait_owner: "waitOwner", card_minutes: "cardMinutes", run_hours: "runHours", role_id: "role",
  change_budget: "changeBudget",
  function_lines: "functionLines", file_lines: "fileLines", by_language: "byLanguage",
};
const renamed = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(renamed);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [
    Object.hasOwn(STORED, key) ? STORED[key] : key,
    key === "by_language" || key === "byLanguage" ? inner : renamed(inner),
  ]));
};

/** Окно шлёт у каждой стадии все поля: пустой файл не файл, а у стадии владельца остаются только её поля. */
function storedStage(sent: unknown): unknown {
  const { produces, ...rest } = renamed(sent) as Record<string, unknown>;
  const file = produces === null || produces === undefined ? {} : { produces };
  if (rest["kind"] !== "owner") return { ...rest, ...file };
  const { key, title, decision, live } = rest;
  return { key, title, kind: "owner", ...file, ...(decision === undefined ? {} : { decision }), ...(live === undefined ? {} : { live }) };
}

const definitionOf = (stages: readonly unknown[], limits: unknown) => ({ stages: stages.map(storedStage), limits: renamed(limits) }) as never;

function known(ctx: OperationContext, catalog: ModelCatalog | undefined): Known {
  return {
    roles: listRoles(ctx.tx).map((role) => role.id),
    // Молчащий провайдер — «не прочитан», а не «моделей нет».
    models: catalog === undefined || catalog.unreadable.length > 0 ? null
      : catalog.models.map(({ providerId, modelId }) => ({ provider_id: providerId, model_id: modelId })),
  };
}

/** Конвейер — настройка всего узла: ревизии и названной области у его команд нет. */
function parsed<S extends z.ZodType>(schema: S, ctx: OperationContext): z.output<S> {
  const payload = parsePayload(schema, ctx);
  if (ctx.envelope.expected_rev !== undefined) reject("invalid_payload", { field: "expected_rev" });
  if (Object.values(ctx.envelope.scope).some((value) => value !== undefined)) reject("scope_mismatch");
  return payload;
}

const stamp = (ctx: OperationContext): Stamp => ({ actor: ctx.actor.id, now: ctx.now });
const changed = (id: string, version: number): OperationOutcome =>
  ({ entityRefs: [{ type: "pipeline", id, rev: version }], newRev: version, payload: { pipeline_id: id, version } });

function outcome(id: string, saved: Saved): OperationOutcome {
  if (saved.ok) return changed(id, saved.version);
  // `params.issues` контракта — список: общий тип параметров скаляры, а окно читает его как неизвестное значение.
  return reject(saved.code, saved.code === "pipeline_invalid" ? ({ issues: saved.issues } as unknown as ErrorParams) : {});
}

const found = (rules: PipelineRules, ctx: OperationContext, id: string) => rules.pipeline(ctx.tx, id) ?? reject("pipeline_not_found");

const create = ({ rules, catalog }: PipelineDefDeps): OperationHandler => (ctx) => {
  const { name, stages, limits } = parsed(Create, ctx);
  const id = ctx.newId();
  return outcome(id, rules.save(ctx.tx, { id, name, definition: definitionOf(stages, limits), base_version: 0, known: known(ctx, catalog()) }, stamp(ctx)));
};

const save = ({ rules, catalog }: PipelineDefDeps): OperationHandler => (ctx) => {
  const { pipeline_id: id, base_version, name, stages, limits } = parsed(Save, ctx);
  found(rules, ctx, id);
  return outcome(id, rules.save(ctx.tx, { id, name, definition: definitionOf(stages, limits), base_version, known: known(ctx, catalog()) }, stamp(ctx)));
};

/** Копия берёт нынешнюю версию как есть: она уже проверена. */
const copy = ({ rules }: PipelineDefDeps): OperationHandler => (ctx) => {
  const { pipeline_id: source, name } = parsed(Copy, ctx);
  const { stages, limits } = rules.version(ctx.tx, source, found(rules, ctx, source).head_version)!;
  const id = ctx.newId();
  return outcome(id, rules.save(ctx.tx, { id, name, definition: { stages, limits } as never, base_version: 0 }, stamp(ctx)));
};

const archive = ({ rules }: PipelineDefDeps): OperationHandler => (ctx) => {
  const { pipeline_id: id } = parsed(Archive, ctx);
  const { state, head_version } = found(rules, ctx, id);
  // Заявка в бэклоге архивный конвейер взять уже не сможет, поэтому считается и она.
  const runs = state === "archived" ? 0 : rules.openRuns(ctx.tx, id);
  if (runs > 0) reject("pipeline_has_runs", { runs });
  rules.archive(ctx.tx, id, stamp(ctx));
  return changed(id, head_version);
};

const SHAPE = ["invalid_payload", "scope_mismatch"] as const;

export function createPipelineOperations(deps: PipelineDefDeps): OperationDef[] {
  return [
    { name: "pipeline.create", handler: create(deps), errors: [...SHAPE, "pipeline_invalid", "name_taken"] },
    { name: "pipeline.save", handler: save(deps), errors: [...SHAPE, "pipeline_invalid", "name_taken", "pipeline_not_found", "version_conflict", "pipeline_archived"] },
    { name: "pipeline.copy", handler: copy(deps), errors: [...SHAPE, "pipeline_not_found", "name_taken", "pipeline_invalid"] },
    { name: "pipeline.archive", handler: archive(deps), errors: [...SHAPE, "pipeline_not_found", "pipeline_has_runs"] },
  ];
}
