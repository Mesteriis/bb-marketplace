// P3B-07: инструмент агента и RPC панели для оценки задачи. Адаптер только переводит вызов хоста в конверт команды: права,
// значения и запись — в `core/application/forecast`. Свидетельство канала даёт обязательный разрешатель хоста (P3B-05,
// P3C-06): тело вызова субъекта не несёт; без разрешателя регистрации нет, неопознанный вызов получает отказ без обращения к
// приложению. На пути панели идентификатор команды приходит из запроса — доказательство владельца подписывает именно его.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import { operationError } from "../../core/application/errors.ts";
import type { Application } from "../../core/application/execute.ts";
import { failed, type Result } from "../../core/application/result.ts";
import { readEstimate, type TaskEstimate } from "../../core/storage/task-estimates.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

export interface EstimateTransportDeps {
  readonly application: Application;
  readonly read: UnitOfWork["read"];
  readonly now: () => number;
  /** UUIDv7 команды инструмента: каждый вызов — новое намерение, значит новая команда. */
  readonly newCommandId: () => string;
}

export type ResolveToolActor = (context: { readonly threadId: string; readonly projectId: string }) => ChannelEvidence | undefined;
export type ResolveRpcActor = (context: unknown) => ChannelEvidence | undefined;

const task_id = z.string().min(1);
const setInput = z.strictObject({
  task_id, plan_rev: z.number(), expected_rev: z.number().int().nonnegative(), min_s: z.number(), likely_s: z.number(), max_s: z.number(),
  stages: z.array(z.array(z.union([z.string(), z.number()]))).optional(), hard_bounds: z.boolean(), note: z.string().optional(),
});
const getInput = z.strictObject({ task_id, rev: z.number().int().positive().optional() });
// Без идентификатора запрос панели доходит до приложения и получает его отказ `invalid_envelope`: схема его не подменяет.
const command_id = z.string().optional();
const rpcSetInput = setInput.extend({ command_id });
const rpcGetInput = getInput.extend({ command_id });

export interface EstimateRead {
  readonly result: Result;
  readonly estimate: TaskEstimate | null;
}

const unresolved = (): Result =>
  failed("rejected", operationError("permission_denied", { reason: "snapshot_unavailable" }, { retryable: true }));

/** Идентификатор команды: у инструмента его выдаёт адаптер, у панели он приходит из запроса. */
type CommandId = () => string | undefined;

function execute(deps: EstimateTransportDeps, evidence: ChannelEvidence, commandId: CommandId, name: string, task: string, rest: { payload: object; expected_rev?: number }): Result {
  const id = commandId();
  return deps.application.execute({ command_id: id, name, scope: { task }, issued_at: deps.now(), correlation_id: id, ...rest }, evidence);
}

function setEstimate(deps: EstimateTransportDeps, evidence: ChannelEvidence | undefined, commandId: CommandId, input: z.infer<typeof setInput>): Result {
  if (!evidence) return unresolved();
  const { task_id: task, expected_rev, ...payload } = input;
  return execute(deps, evidence, commandId, "task.estimate.set", task, { payload, expected_rev });
}

function getEstimate(deps: EstimateTransportDeps, evidence: ChannelEvidence | undefined, commandId: CommandId, { task_id: task, rev }: z.infer<typeof getInput>): EstimateRead {
  if (!evidence) return { result: unresolved(), estimate: null };
  const result = execute(deps, evidence, commandId, "task.estimate.get", task, { payload: rev === undefined ? {} : { rev } });
  // Содержимое читается только после успешной проверки права и области и только названной в ответе версии.
  if (result.status !== "ok" || result.new_rev === undefined) return { result, estimate: null };
  const read = result.new_rev;
  return { result, estimate: deps.read((reader) => readEstimate(reader, task, read)) ?? null };
}

export function registerEstimateTools(agents: Pick<BbPluginApi["agents"], "registerTool">, deps: EstimateTransportDeps, resolve: ResolveToolActor): boolean {
  if (typeof resolve !== "function") return false;
  agents.registerTool({
    name: "imperium_estimate_set",
    description: "Задать оценку задачи в секундах: минимум, вероятно, максимум. Новая версия не заменяет прежние.",
    parameters: setInput,
    execute: (input, context) => JSON.stringify(setEstimate(deps, resolve(context), deps.newCommandId, input)),
  });
  agents.registerTool({
    name: "imperium_estimate_get",
    description: "Прочитать оценку задачи: указанную версию или последнюю.",
    parameters: getInput,
    execute: (input, context) => JSON.stringify(getEstimate(deps, resolve(context), deps.newCommandId, input)),
  });
  return true;
}

export function registerEstimateRpc(rpc: Pick<BbPluginApi["rpc"], "register">, deps: EstimateTransportDeps, resolve: ResolveRpcActor): boolean {
  if (typeof resolve !== "function") return false;
  rpc.register(
    { taskEstimateSet: { input: rpcSetInput, output: z.custom<Result>() }, taskEstimateGet: { input: rpcGetInput, output: z.custom<EstimateRead>() } },
    {
      taskEstimateSet: ({ command_id: id, ...input }, context) => setEstimate(deps, resolve(context), () => id, input),
      taskEstimateGet: ({ command_id: id, ...input }, context) => getEstimate(deps, resolve(context), () => id, input),
    },
  );
  return true;
}
