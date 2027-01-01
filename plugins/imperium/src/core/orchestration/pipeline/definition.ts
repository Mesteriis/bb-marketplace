import { ScopePaths } from "../../domain/card-scope.ts";
// К1 (T1575): что допускает версия конвейера. Проверка одна для встроенного конвейера и конвейера владельца; коды и
// форма отказа — из contract.md (`pipeline_invalid`).
import { z } from "zod";
import { INTRODUCTION_PIPELINE, isIntroduction } from "../../domain/introduction.ts";
import { CODE_LANGUAGES } from "../../domain/pipeline-checks.ts";
import { opponentStage, researchStep, researchSurvey } from "./research.ts";
import { INTRODUCTION_SCHEME_STAGE, SCHEME_PIPELINE, schemeStage } from "./builtin-scheme.ts";
import { existingProjectPipeline } from "./builtin-existing-project.ts";
import type { ModelRef, PipelineDefinition, QualityStep, Stage, WorkStage } from "./types.ts";

export type DefinitionIssueCode =
  | "key_duplicate" | "kind_order" | "role_unknown" | "model_unknown" | "verifier_same_model" | "parallel_range" | "returns_range"
  | "minutes_range" | "stages_empty" | "verify_range" | "quality_duplicate" | "quality_range"
  // Сверх перечня контракта: случаи, для которых в нём кода нет.
  | "opponent_duplicate" | "role_duplicate" | "verify_empty" | "commands_misplaced" | "produces_invalid" | "limits_range" | "shape_invalid" | "scope_path_invalid" | "introduction_fixed";

/** `field` — поле тела команды (`snake_case`); `stage_key: null` — поле всей версии, `#2` — вторая стадия без годного ключа. */
export interface DefinitionIssue {
  readonly stage_key: string | null;
  readonly field: string;
  readonly code: DefinitionIssueCode;
}

export type Checked =
  | { readonly ok: true; readonly definition: PipelineDefinition }
  | { readonly ok: false; readonly issues: readonly DefinitionIssue[] };

/** Что есть на узле: роли хранилища и каталог моделей (`null` — не получен, модели тогда не сверяются). */
export interface Known {
  readonly roles: readonly string[];
  readonly models: readonly ModelRef[] | null;
}

const name = z.string().min(1);
const count = (min: number, max: number) => z.number().int().min(min).max(max);
/** Проверяющих агентов на стадии; шагов всего — вдвое больше, чтобы шаги команд не раздували версию. */
const MAX_VERIFIERS = 10;
const Model = z.strictObject({ provider_id: name, model_id: name });
const Role = z.strictObject({ role: name, model: Model });
const nullableLimit = z.number().int().nullable();
const languageKeys: ReadonlySet<string> = new Set(CODE_LANGUAGES);
// Ключи проверяются до разбора объекта: разборщик может пропустить `__proto__`.
const ByLanguage = z.custom((input) =>
  typeof input === "object" && input !== null && Object.keys(input).every((key) => languageKeys.has(key)))
  .pipe(z.partialRecord(z.enum(CODE_LANGUAGES), z.strictObject({ complexity: z.number().int().optional() })));
const Step = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("commands") }),
  z.strictObject({ kind: z.literal("agent"), role: name, model: Model }),
  z.strictObject({
    kind: z.literal("quality"), mode: z.enum(["observe", "no-regression", "strict"]),
    limits: z.strictObject({ complexity: nullableLimit, functionLines: nullableLimit, fileLines: nullableLimit }),
    byLanguage: ByLanguage,
  }),
]);
const Key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
/** Файл внутри репозитория: не от корня диска, без пустых и точечных частей, не в `.git`. */
const inRepository = (path: string): boolean =>
  !/[\\\u0000]/.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const File = name.refine(inRepository);
const StageSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    key: Key, title: name, kind: z.enum(["agent", "plan", "fanout"]), roles: z.array(Role).min(1),
    permissionMode: z.enum(["accept-edits", "auto", "full"]), parallel: count(1, 20), produces: File.optional(),
    source: Key.optional(),
    changeBudget: z.strictObject({ maxFiles: count(1, 100_000), maxLines: count(1, 10_000_000), protectedPaths: ScopePaths }).optional(),
    verify: z.array(Step).max(2 * MAX_VERIFIERS), waitOwner: z.boolean(), returns: count(0, 10), cardMinutes: count(1, 1440),
  }),
  z.strictObject({ key: Key, title: name, kind: z.literal("owner"), produces: File.optional(), decision: z.enum(["new-project", "existing-project"]).optional(),
    live: Role.extend({ returns: count(0, 10), cardMinutes: count(1, 1440) }).optional() }),
]);
const Definition = z.strictObject({ stages: z.array(StageSchema).min(1), limits: z.strictObject({ cards: count(1, 500), runHours: count(1, 168) }) });

const RANGE: Readonly<Record<string, DefinitionIssueCode>> = {
  parallel: "parallel_range", returns: "returns_range", card_minutes: "minutes_range", produces: "produces_invalid", verify: "verify_range",
};
/** Имя поля, каким его шлёт окно. */
const sent = (part: PropertyKey): string => (part === "role" ? "role_id" : String(part).replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`));

function shapeIssue(value: unknown, path: readonly PropertyKey[]): DefinitionIssue {
  const [head, at, ...rest] = path;
  if (head === "limits") return { stage_key: null, field: path.map(sent).join("."), code: "limits_range" };
  if (head !== "stages" || typeof at !== "number") return { stage_key: null, field: path.map(sent).join("."), code: head === "stages" ? "stages_empty" : "shape_invalid" };
  // Негодный ключ мог быть чем угодно, в том числе секретом: ни окну, ни журналу команд он не возвращается.
  const key = Key.safeParse((value as { stages: readonly { key?: unknown }[] }).stages[at]?.key);
  const field = rest.map(sent).join(".");
  const code = field.startsWith("change_budget.protected_paths") ? "scope_path_invalid" : RANGE[field.replace(/^live\./u, "")] ?? "shape_invalid";
  return { stage_key: key.success ? key.data : `#${at + 1}`, field, code };
}

type Found = readonly [field: string, code: DefinitionIssueCode];

const sameModel = (a: ModelRef, b: ModelRef): boolean => a.provider_id === b.provider_id && a.model_id === b.model_id;

function qualityIssues(step: QualityStep, at: string): Found[] {
  const { complexity, functionLines, fileLines } = step.limits;
  const limits: (readonly [string, number | null, number, number])[] = [
    ["limits.complexity", complexity, 1, 100],
    ["limits.function_lines", functionLines, 10, 2000],
    ["limits.file_lines", fileLines, 50, 20_000],
    ...Object.entries(step.byLanguage).map(([language, limit]) => [`by_language.${language}.complexity`, limit.complexity ?? null, 1, 100] as const),
  ];
  return limits.flatMap(([field, value, min, max]): Found[] =>
    value !== null && (value < min || value > max) ? [[`${at}.${field}`, "quality_range"]] : []);
}

/** Роли не повторяются; проверяющий не на модели ни одного автора (D370); команды — только там, где их даёт план. */
function workIssues(stage: WorkStage, proposal: boolean, introduction: boolean): Found[] {
  const repeated = stage.roles.flatMap(({ role }, index): Found[] =>
    stage.roles.findIndex((entry) => entry.role === role) === index ? [] : [[`roles.${index}.role_id`, "role_duplicate"]]);
  const quality = stage.verify.findIndex((step) => step.kind === "quality");
  const checks = stage.verify.flatMap((step, index): Found[] => {
    if (step.kind === "commands") return !introduction && (stage.kind === "fanout" || proposal) ? [] : [[`verify.${index}`, "commands_misplaced"]];
    if (step.kind === "quality") return [
      ...(index === quality ? [] : [[`verify.${index}`, "quality_duplicate"] as const]),
      ...qualityIssues(step, `verify.${index}`),
    ];
    return stage.roles.some((author) => sameModel(author.model, step.model)) ? [[`verify.${index}.model`, "verifier_same_model"]] : [];
  });
  // Исполнение без единой проверки принимало бы работу, которую никто не смотрел.
  const unchecked: Found[] = stage.kind === "fanout" && stage.verify.length === 0 && !introduction ? [["verify", "verify_empty"]] : [];
  const crowded: Found[] = stage.verify.filter((step) => step.kind === "agent").length > MAX_VERIFIERS ? [["verify", "verify_range"]] : [];
  return [...repeated, ...checks, ...unchecked, ...crowded];
}

/** План и исполнение стоят парой; владелец один и последним. */
function inOrder(stages: readonly Stage[], at: number, introduction: boolean, scheme: boolean): boolean {
  const stage = stages[at]!;
  const { kind } = stage;
  const last = at === stages.length - 1;
  if (kind === "owner") return last;
  if (last) return scheme && kind === "agent";
  if (kind === "plan") return stages[at + 1]!.kind === "fanout";
  return kind !== "fanout" || stages[at - 1]?.kind === "plan" || (introduction && stage.source !== undefined);
}

function fileIssues(stages: readonly Stage[], at: number): Found[] {
  const { kind, produces } = stages[at]!;
  if (produces === undefined) return kind === "plan" || researchSurvey({ stages }, stages[at]) ? [["produces", "produces_invalid"]] : [];
  return stages.findIndex((other) => other.produces === produces) === at ? [] : [["produces", "produces_invalid"]];
}

const who = (stage: Stage): readonly (readonly [string, string, ModelRef])[] => stage.kind === "owner"
  ? stage.live ? [["live", stage.live.role, stage.live.model]] : [] : [
  ...stage.roles.map((entry, index) => [`roles.${index}`, entry.role, entry.model] as const),
  ...stage.verify.flatMap((step, index) => (step.kind === "agent" ? [[`verify.${index}`, step.role, step.model] as const] : [])),
];

function unknownIssues(stage: Stage, known: Known): Found[] {
  return who(stage).flatMap(([at, role, model]): Found[] => [
    ...(known.roles.includes(role) ? [] : [[`${at}.role_id`, "role_unknown"] as const]),
    ...(known.models === null || known.models.some((one) => sameModel(one, model)) ? [] : [[`${at}.model`, "model_unknown"] as const]),
  ]);
}

function stageIssues(stages: readonly Stage[], at: number, known: Known | undefined, scheme: boolean): DefinitionIssue[] {
  const stage = stages[at]!;
  const introduction = isIntroduction({ stages });
  const invalidSource = stage.kind !== "owner" && stage.source !== undefined &&
    (!introduction || stage.kind !== "fanout" || !stages.slice(0, at).some(prior => prior.kind === "plan" && prior.key === stage.source));
  const found: Found[] = [
    ...(stages.findIndex((other) => other.key === stage.key) === at ? [] : [["key", "key_duplicate"] as const]),
    ...(inOrder(stages, at, introduction, scheme) ? [] : [["kind", "kind_order"] as const]),
    ...(invalidSource ? [["source", "kind_order"] as const] : []),
    ...fileIssues(stages, at),
    ...(stage.kind === "owner" ? [] : workIssues(stage, stage.produces !== undefined && researchStep({ stages }, stage) === "proposal", introduction)),
    ...(known === undefined ? [] : unknownIssues(stage, known)),
  ];
  return found.map(([field, code]) => ({ stage_key: stage.key, field, code }));
}

/** Карточки стадий вне исполнения заняты заранее: плану должно остаться хотя бы одна. */
function roomIssues({ stages, limits }: PipelineDefinition): DefinitionIssue[] {
  const introduction = isIntroduction({ stages });
  const taken = stages.filter(stage => stage.kind !== "fanout" && !(introduction && (stage.key === "ex-merge" || stage.key === INTRODUCTION_SCHEME_STAGE))).length;
  return limits.cards > taken || !stages.some((stage) => stage.kind === "fanout") ? [] : [{ stage_key: null, field: "limits.cards", code: "limits_range" }];
}

/** Избыточный спор отмечаем один раз, на первой лишней стадии. */
function opponentIssues(definition: PipelineDefinition): DefinitionIssue[] {
  const [, duplicate] = definition.stages.filter((stage) => opponentStage(definition, stage));
  return duplicate === undefined ? [] : [{ stage_key: duplicate.key, field: "roles", code: "opponent_duplicate" }];
}

const fixedStages = existingProjectPipeline(model_id => ({ provider_id: "claude-code", model_id })).definition.stages;

function fixedStage(stage: Stage, expected: Stage): boolean {
  if (stage.kind !== expected.kind || stage.key !== expected.key || stage.produces !== expected.produces) return false;
  if (stage.kind === "owner") return expected.kind === "owner" && stage.decision === expected.decision;
  return expected.kind !== "owner" && stage.source === expected.source && stage.verify.length === 0 &&
    stage.permissionMode === expected.permissionMode && stage.waitOwner === expected.waitOwner && stage.changeBudget === undefined;
}

function fixedIntroduction(definition: PipelineDefinition, id: string | undefined): DefinitionIssue[] {
  if (!isIntroduction(definition) && id !== INTRODUCTION_PIPELINE) return [];
  const { stages } = definition;
  const valid = (id === undefined || id === INTRODUCTION_PIPELINE) && stages.length === fixedStages.length &&
    stages.every((stage, index) => fixedStage(stage, fixedStages[index]!)) && stages.some(stage => schemeSeat(stage, INTRODUCTION_SCHEME_STAGE));
  return valid ? [] : [{ stage_key: null, field: "stages", code: "introduction_fixed" }];
}

function schemeSeat(stage: Stage, key: string): boolean {
  return stage.key === key && stage.kind === "agent" && stage.roles.length === 1 && stage.roles[0]?.role === "imperium-architect";
}

function fixedScheme(definition: PipelineDefinition): DefinitionIssue[] {
  const [stage] = definition.stages;
  const expected = schemeStage({ provider_id: "claude-code", model_id: "sonnet" });
  return stage !== undefined && definition.stages.length === 1 && fixedStage(stage, expected) && schemeSeat(stage, expected.key)
    ? [] : [{ stage_key: null, field: "stages", code: "shape_invalid" }];
}

export function checkDefinition(value: unknown, known?: Known, pipelineId?: string): Checked {
  const parsed = Definition.safeParse(value);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((found) => shapeIssue(value, found.path)) };
  const definition = parsed.data as PipelineDefinition;
  const scheme = pipelineId === SCHEME_PIPELINE;
  const issues = [...definition.stages.flatMap((_stage, at) => stageIssues(definition.stages, at, known, scheme)), ...roomIssues(definition), ...opponentIssues(definition)];
  if (issues.length > 0) return { ok: false, issues };
  const fixed = scheme ? fixedScheme(definition) : fixedIntroduction(definition, pipelineId);
  return fixed.length === 0 ? { ok: true, definition } : { ok: false, issues: fixed };
}
