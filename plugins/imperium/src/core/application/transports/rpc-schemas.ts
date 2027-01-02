import { PROJECT_INTRODUCE_PAYLOAD } from "../ops/project-introduce.ts";
import { REQUIREMENT_CHOICE_ANSWER } from "../ops/requirement-choice.ts";
import { CHANGE_DECIDE_PAYLOAD } from "../ops/change-decision.ts";
import { CHANGE_ANALYZE_PAYLOAD, CHANGE_CREATE_PAYLOAD } from "../ops/change.ts";
import { trialCommand, trialForm } from "../../domain/profile-trial.ts";
import { ROLE_COPY_PAYLOAD, ROLE_RESOURCES_PAYLOAD, ROLE_SAVE_PAYLOAD } from "../ops/role-resources.ts";
import { RUN_CHOICE_PAYLOAD } from "../ops/pipeline-choice.ts";
// P3B-05: схемы вызовов. Тело каждой операции каталога, разбор вызова и сборка конверта без субъекта: `actor` и уровень
// задаёт только `resolveActor`, а поля вызова вне схемы отбрасываются (T203 F-01). Здесь проверяются форма и идентификаторы;
// доменные правила остаются за обработчиками. Схема повторяет поля, которые разбирает обработчик; у операций из
// `PENDING_OPERATIONS` вместо неё заглушка, отклоняющая любое тело.
import { z } from "zod";
import { ReportPayload } from "../result-report-payload.ts";
import { REVIEW_VERIFY_PAYLOAD } from "../review-verify-payload.ts";
import { BLOCK_REASONS, TASK_AVAILABILITY, TASK_PHASES } from "../../domain/index.ts";
import type { CommandScope } from "../envelope.ts";
import { CAMPAIGN_CREATE_PAYLOAD } from "../ops/campaign.ts";
import { RUN_REPEAT_PAYLOAD, RUN_RETURN_PAYLOAD } from "../ops/pipeline-control.ts";
import { REVIEW_IDEAS_DELETE_PAYLOAD, RUN_DELETE_PAYLOAD, RUN_UPDATE_PAYLOAD } from "../ops/pipeline-idea.ts";
import { RUN_ACCEPT_PAYLOAD, RUN_CREATE_PAYLOAD, RUN_PAUSE_PAYLOAD, RUN_RESUME_PAYLOAD, RUN_START_PAYLOAD } from "../ops/pipeline-run.ts";
import { DEPARTMENTS } from "../permissions/templates.ts";
import { operationError } from "../errors.ts";
import type { ResultError } from "../result.ts";
import { checkedId, type Transport } from "./actor-resolution.ts";
import { REVISION_AT_ENTRY } from "./connected.ts";
import { EXPOSURE, isExposed, PENDING_OPERATIONS, type CatalogOperation, type PendingOperation } from "./exposure.ts";

const BAD_ID = "bad_identifier";

/** Идентификатор годной формы, значение не меняется (T257 R-19); негодная строка — `invalid_envelope`, не строка — `invalid_input`. */
const identifier = z.string().transform((value, ctx) => {
  const id = checkedId(value);
  if (id !== undefined) return id;
  ctx.addIssue({ code: "custom", message: BAD_ID });
  return z.NEVER;
});

const text = z.string().refine((value) => value.trim() !== "");
const revision = z.number().int().min(0);
const limit = z.number().int().min(1).max(200).optional();
const nothing = z.strictObject({});
const fileCheck = z.strictObject({ path: z.string(), expect: z.strictObject({ kind: z.string(), value: z.string().optional() }) });
const strings = z.array(z.string());
const roleName = z.string().trim().min(1).max(80);
const looseObject = z.record(z.string(), z.unknown());
const pipelineBody = { name: roleName, stages: z.array(looseObject).max(50), limits: looseObject };
/** Идентификаторы модели принадлежат провайдеру: их форму конверт не сужает. */
const chosenModel = z.strictObject({ provider_id: text, model_id: text });
const executorTools = z.array(z.enum(["result.report", "task.transition", "review.verify"]));

const assign = z.strictObject({
  profile_revision_id: identifier, assignee_node_id: identifier, assignee_host_id: identifier.optional(),
  // P6A-12: та же закрытая форма, что в обработчике.
  authority: z.strictObject({ review_tasks: z.array(identifier).min(1).refine((ids) => new Set(ids).size === ids.length).optional() }).optional(),
  side_effecting: z.boolean().optional(), retry_on_absence: z.boolean().optional(),
});
const estimate = z.strictObject({
  plan_rev: revision, min_s: z.number(), likely_s: z.number(), max_s: z.number(),
  stages: z.array(z.tuple([z.string(), z.number()])).optional(), hard_bounds: z.boolean(), note: z.string().optional(),
});
/** Заглушки строятся по списку ожидающих; настоящая схема ниже их перекрывает только вместе с удалением из списка. */
const stubs = Object.fromEntries(Object.keys(PENDING_OPERATIONS).map((name) => [name, z.never() as z.ZodType])) as Record<PendingOperation, z.ZodType>;

export const PAYLOAD_SCHEMAS: Readonly<Record<CatalogOperation, z.ZodType>> = {
  ...stubs,
  "freeze_new": nothing, "launch.unfreeze": nothing, "request_stop": z.strictObject({ attempt_id: identifier }),
  "project.bind": z.strictObject({
    project_id: identifier.optional(), new_project_name: z.string().optional(), node_id: identifier, bb_project_id: identifier,
  }),
  "project.introduce": PROJECT_INTRODUCE_PAYLOAD,
  "project.scheme.compose": nothing,
  "project.unbind": z.strictObject({ binding_id: identifier }),
  "campaign.create": CAMPAIGN_CREATE_PAYLOAD,
  "question.answer": REQUIREMENT_CHOICE_ANSWER,
  "change.create": CHANGE_CREATE_PAYLOAD, "change.analyze": CHANGE_ANALYZE_PAYLOAD, "change.decide": CHANGE_DECIDE_PAYLOAD,
  "task.create": z.strictObject({ title: text, project_id: identifier.optional(), parent_id: identifier.optional(), priority: z.number().int().optional() }),
  // Пустое изменение обработчик отклоняет — транспорт тоже.
  "task.update": z.strictObject({ title: text.optional(), priority: z.number().int().optional() })
    .refine((body) => body.title !== undefined || body.priority !== undefined),
  "task.transition": z.strictObject({ to: z.enum(TASK_PHASES), change_request_id: identifier.optional() }),
  "task.assign": assign,
  "task.pause": nothing, "task.resume": nothing, "task.cancel": nothing, "task.archive": nothing,
  "task.dependency_replace": z.strictObject({ from: identifier, to: identifier.nullable() }),
  "task.dependency_add": z.strictObject({ depends_on: identifier }),
  "task.estimate.set": estimate, "task.estimate.get": z.strictObject({ rev: z.number().int().positive().optional() }),
  "view.filter": z.strictObject({
    phase: z.enum(TASK_PHASES).optional(), availability: z.enum(TASK_AVAILABILITY).optional(), block_reason: z.enum(BLOCK_REASONS).optional(), limit,
  }),
  "view.history": z.strictObject({ limit }), "view.search": z.strictObject({ query: text, limit }),
  "context.request": z.strictObject({ missing: z.array(text).min(1), question: text.optional() }),
  "result.report": ReportPayload,
  "campaign.pause": nothing, "campaign.resume": nothing, "campaign.finish": nothing,
  "node.admit_local": z.strictObject({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }),
  // P6A-10b: права роли и пределы проверяет обработчик; здесь форма.
  "role.create": z.strictObject({ name: roleName, department: z.enum(DEPARTMENTS), permissions: z.array(identifier).min(1) }),
  "role.resources.set": ROLE_RESOURCES_PAYLOAD,
  "role.save": ROLE_SAVE_PAYLOAD, "role.copy": ROLE_COPY_PAYLOAD,
  "profile.validate": trialForm, "profile.trial": trialCommand,
  "profile.create": z.strictObject({ name: roleName, role_id: identifier, model: chosenModel, tools: executorTools, host_id: identifier.optional() }),
  "profile.edit": z
    .strictObject({ profile_id: identifier, role_id: identifier.optional(), model: chosenModel.optional(), tools: executorTools.optional(), host_id: identifier.optional() })
    .refine((body) => body.role_id !== undefined || body.model !== undefined || body.tools !== undefined || body.host_id !== undefined),
  "profile.publish": z.strictObject({
    profile_id: identifier, revision_id: identifier,
    grant: z.strictObject({ content_hash: z.string().regex(/^[0-9a-f]{64}$/), widened: strings }).optional(),
  }),
  "profile.archive": z.strictObject({ profile_id: identifier, archived: z.boolean() }),
  // P3B-15: здесь только форма; пределы и чужой режим называет обработчик.
  "team.limits.set": z.strictObject({
    executors: z.number(), reviewers: z.number(),
    expected: z.strictObject({ executors: z.number().nullable(), reviewers: z.number().nullable() }),
  }),
  "launch.settings.set": z.strictObject({
    permissionMode: z.string(), allowedProjects: strings, attestedProviders: strings,
    expected: z.strictObject({ permissionMode: z.string(), allowedProjects: strings, attestedProviders: strings }),
  }),
  "attempt.start": nothing,
  "effects.release": z.strictObject({ boot_id: identifier, pending_hash: z.string().regex(/^[0-9a-f]{64}$/) }),
  // P7-14: здесь только форма; путь, вид ожидания и длину проверяет обработчик.
  "criteria.modify": z.union([
    z.strictObject({ change: z.literal("add"), text: z.string(), check: fileCheck }),
    z.strictObject({ change: z.literal("edit"), criterion_id: identifier, text: z.string().optional(), check: fileCheck.optional() }),
  ]),
  "check.run": nothing,
  // P7-06, P7-06b: приёмка и проверка; условия — в обработчиках.
  "task.accept": z.strictObject({ shown_mark: text.optional() }),
  "review.request": nothing,
  "review.verify": REVIEW_VERIFY_PAYLOAD.extend({ comment: text.pipe(REVIEW_VERIFY_PAYLOAD.shape.comment.unwrap()).optional() }),
  // T1552: замечание владельца уходит в поручение новой попытки; предел — чтобы поручение оставалось запускаемым.
  "review.reject": z.strictObject({ comment: text.pipe(z.string().max(4000)).optional(), attempt_id: identifier.optional() }),
  // К10 (T1575): форма; поля стадий и пределы называет проверка версии, с адресом.
  "pipeline.create": z.strictObject(pipelineBody),
  "pipeline.save": z.strictObject({ pipeline_id: identifier, base_version: z.number().int().min(1), ...pipelineBody }),
  "pipeline.copy": z.strictObject({ pipeline_id: identifier, name: roleName }),
  "pipeline.archive": z.strictObject({ pipeline_id: identifier }),
  // К8 (T1575): тела `pipeline.run.*`.
  "pipeline.run.create": RUN_CREATE_PAYLOAD,
  "pipeline.run.accept": RUN_ACCEPT_PAYLOAD,
  "pipeline.run.choose": RUN_CHOICE_PAYLOAD,
  "pipeline.run.start": RUN_START_PAYLOAD, "pipeline.run.pause": RUN_PAUSE_PAYLOAD, "pipeline.run.resume": RUN_RESUME_PAYLOAD, "pipeline.run.stop": nothing,
  "pipeline.run.return": RUN_RETURN_PAYLOAD, "pipeline.run.repeat": RUN_REPEAT_PAYLOAD,
  "pipeline.run.update": RUN_UPDATE_PAYLOAD, "pipeline.run.delete": RUN_DELETE_PAYLOAD, "pipeline.run.delete.selected": REVIEW_IDEAS_DELETE_PAYLOAD,
};

/** Схемы операций транспорта в порядке таблицы. */
export const exposedSchemas = (transport: Transport): Readonly<Record<string, z.ZodType>> => Object.fromEntries(
  (Object.keys(EXPOSURE) as CatalogOperation[]).filter((name) => isExposed(name, transport)).map((name) => [name, PAYLOAD_SCHEMAS[name]]),
);

export const RPC_PAYLOADS = exposedSchemas("rpc");

// Строго: опечатка в ключе меняет то, что проверит guard.
const scope = z.strictObject({
  campaign: identifier.optional(), project: identifier.optional(), task: identifier.optional(), node: identifier.optional(),
});

export interface TransportIds {
  readonly now: () => number;
  /** UUIDv7 нового намерения (ADR-0006 §1): после отказа `retryable=false` прежний идентификатор не повторяется. */
  readonly newCommandId: () => string;
}

/** Конверт без субъекта: его `execute` получает вторым аргументом. */
export interface CallEnvelope {
  readonly command_id: string;
  readonly name: string;
  readonly scope: CommandScope;
  readonly payload: unknown;
  readonly expected_rev?: number;
  readonly issued_at: number;
  readonly correlation_id: string;
}
export type ParsedCall = { readonly ok: true; readonly envelope: CallEnvelope } | { readonly ok: false; readonly error: ResultError };

interface Fields {
  readonly command_id?: string;
  readonly correlation_id?: string;
  readonly scope: CommandScope;
  readonly payload: unknown;
  readonly expected_rev?: number;
}

/** Панель обязана назвать ревизию существующей цели (D805): иначе подписанная ревизия обходится пустым значением. */
const lacksRevision = (transport: Transport, name: string, { expected_rev }: Fields): boolean =>
  transport === "rpc" && expected_rev === undefined && REVISION_AT_ENTRY.required.includes(name);

/** Только у панели `command_id` приходит от клиента: он повторяет его при отсутствии ответа. */
function callSchema(transport: Transport, payload: z.ZodType) {
  const intent = { scope, payload, expected_rev: revision.optional() };
  return transport === "rpc" ? z.object({ ...intent, command_id: identifier, correlation_id: identifier.optional() }) : z.object(intent);
}

function refusedField(issue: z.core.$ZodIssue): ParsedCall {
  const code = issue.message === BAD_ID ? "invalid_envelope" : "invalid_input";
  return { ok: false, error: operationError(code, { field: issue.path.join(".") || "input" }) };
}

function envelopeOf(name: string, fields: Fields, ids: TransportIds): CallEnvelope {
  const command_id = fields.command_id ?? ids.newCommandId();
  return {
    command_id, name, scope: fields.scope, payload: fields.payload,
    ...(fields.expected_rev === undefined ? {} : { expected_rev: fields.expected_rev }),
    issued_at: ids.now(), correlation_id: fields.correlation_id ?? command_id,
  };
}

/** Разбор вызова транспорта по его таблице схем: операция вне таблицы этому транспорту не доступна. */
export function parseCall(
  transport: Transport, payloads: Readonly<Record<string, z.ZodType>>, name: string, input: unknown, ids: TransportIds,
): ParsedCall {
  if (!Object.hasOwn(payloads, name)) return { ok: false, error: operationError("unknown_operation", { name }) };
  const parsed = callSchema(transport, payloads[name]!).safeParse(input);
  if (!parsed.success) return refusedField(parsed.error.issues[0]!);
  const fields = parsed.data as Fields;
  if (lacksRevision(transport, name, fields)) return { ok: false, error: operationError("invalid_payload", { field: "expected_rev" }) };
  return { ok: true, envelope: envelopeOf(name, fields, ids) };
}

export const parseRpcCall = (name: string, input: unknown, ids: TransportIds): ParsedCall => parseCall("rpc", RPC_PAYLOADS, name, input, ids);
