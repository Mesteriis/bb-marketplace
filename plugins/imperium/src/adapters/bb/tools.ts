// P3C-06: инструменты исполнителя. Тред и отмену даёт контекст вызова, провайдера транспорт читает у хоста по треду;
// из тела инструмента берётся только намерение. Не прочитан провайдер треда — отказ до `execute`.
import type { BbPluginApi, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ReportPayload } from "../../core/application/result-report-payload.ts";
import { REVIEW_VERIFY_PAYLOAD } from "../../core/application/review-verify-payload.ts";
import { operationError } from "../../core/application/errors.ts";
import type { ChannelEvidence } from "../../core/application/envelope.ts";
import { canRecordLateReport, recordLateReport } from "../../core/application/ops/late-report.ts";
import { testerScope } from "../../core/application/ops/tester-scope.ts";
import type { Result } from "../../core/application/result.ts";
import { CONNECTED } from "../../core/application/transports/connected.ts";
import type { CallEnvelope, TransportIds } from "../../core/application/transports/rpc-schemas.ts";
import { parseToolCall } from "../../core/application/transports/tool-schemas.ts";
import { TASK_PHASES } from "../../core/domain/index.ts";
import { isPendingLaunch } from "../../core/orchestration/dispatch/start-reads.ts";
import { touchRun } from "../../core/orchestration/pipeline/store.ts";
import { EXECUTOR_TOOLS } from "../../core/ports/executor-tools.ts";
import type { ThreadsPort } from "../../core/ports/index.ts";
import type { ThreadSnapshot } from "../../core/ports/threads.ts";
import { safeLog } from "./events.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { outward, oversized, refused, unknownOutcome } from "./panel.ts";
import { testerIntrusion } from "./tester-scope.ts";

export type ToolOperation = (typeof CONNECTED.tool)[number];

interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodType;
}

const scope = z.object({ task: z.string().describe("Идентификатор задачи своей попытки") });
const expected_rev = z.number().int().min(0).optional().describe("Ожидаемая ревизия задачи, если известна");

export const TOOL_DEFINITIONS: Readonly<Record<ToolOperation, ToolDefinition>> = {
  "task.transition": {
    name: EXECUTOR_TOOLS["task.transition"],
    description: "Перевести свою задачу в другую фазу, в том числе сдать в проверку. «Принято» этим инструментом не ставится.",
    parameters: z.object({ scope, payload: z.strictObject({ to: z.enum(TASK_PHASES), change_request_id: z.string().optional() }), expected_rev }),
  },
  "review.verify": {
    name: EXECUTOR_TOOLS["review.verify"],
    description: "Вынести вердикт по чужой задаче, проверка которой тебе поручена. Свою работу проверить нельзя; принять задачу этим инструментом нельзя.",
    parameters: z.object({
      scope: z.object({ task: z.string().describe("Идентификатор проверяемой задачи из поручения") }),
      payload: REVIEW_VERIFY_PAYLOAD,
      expected_rev: z.number().int().min(0).describe("Ревизия проверяемой задачи, названная в поручении"),
    }),
  },
  "result.report": {
    name: EXECUTOR_TOOLS["result.report"],
    description: "Отчитаться о результате своей задачи: итог, краткая сводка и команда проверки. Только специалист последнего захода добавляет блок diagnosis.",
    parameters: z.object({
      scope, payload: ReportPayload, expected_rev,
    }),
  },
};

const CANCELLED: PluginAgentToolResult = { content: [{ type: "text", text: "Вызов отменён" }], isError: true };
/** Исход команды; `note` — фраза для исполнителя сверх кода отказа. */
const reply = (result: Result, note?: string): PluginAgentToolResult => ({
  content: [{ type: "text", text: JSON.stringify(outward(result)) }, ...(note === undefined ? [] : [{ type: "text" as const, text: note }])],
  isError: result.status !== "ok" && result.status !== "accepted_pending",
});

function verdictNextStep({ reason, missing, foreign, repeated, withoutReason, example }: Readonly<Record<string, unknown>>): string | undefined {
  if (reason === "model_mismatch") return "BB показывает другую модель или поставщика этого треда. Вердикт не принят. Сообщи владельцу о расхождении.";
  if (reason === "review_new_findings") return `Новые замечания требуют вердикта fail. Пример payload: ${String(example)}`;
  if (reason === "plan_answers") return [
    "Исправь payload.planAnswers и повтори вердикт с прежней ревизией.",
    ...(missing ? [`Ответь по флагам: ${String(missing)}.`] : []),
    ...(foreign ? [`Убери флаги, которых нет в поручении: ${String(foreign)}.`] : []),
    ...(repeated ? [`Оставь один ответ на флаг: ${String(repeated)}.`] : []),
  ].join(" ");
  if (reason !== "review_answers") return undefined;
  return [
    "Исправь payload.answers и повтори вердикт с прежней ревизией.",
    ...(missing ? [`Нужен ответ fixed или withdrawn по номерам: ${String(missing)}.`] : []),
    ...(foreign ? [`Убери номера вне открытых замечаний твоего шага: ${String(foreign)}.`] : []),
    ...(repeated ? [`Оставь один ответ на номер: ${String(repeated)}.`] : []),
    ...(withoutReason ? [`Укажи, где исправлено или почему снято, для номеров: ${String(withoutReason)}.`] : []),
    `Пример полей payload: ${String(example)}`,
  ].join(" ");
}

/** Отказы, которые исполнитель исправляет в том же ходе: кроме кода — фраза, что сделать. */
const NEXT_STEP: Readonly<Record<string, (params: Readonly<Record<string, unknown>>) => string | undefined>> = {
  acceptance_not_permitted: verdictNextStep,
  verdict_required: ({ task }) => `Сначала вынеси вердикт инструментом ${EXECUTOR_TOOLS["review.verify"]} по задаче ${String(task)}, потом сдавайся.`,
  tester_scope: ({ files, restore }) => `Тестировщик только добавляет новые файлы тестов и новые строки в них. Лишнее в твоей копии: ${String(files)}. Выполни из корня копии и повтори вердикт:\n${String(restore)}\nЕсли дело в ошибке продукта или в неверном тесте автора — вынеси вердикт fail с замечанием.`,
};
const spoken = (result: Result): PluginAgentToolResult =>
  reply(result, result.error === undefined || !Object.hasOwn(NEXT_STEP, result.error.code) ? undefined : NEXT_STEP[result.error.code]!(result.error.params));

/** Вердикт `pass` тестировщика сверяется с его рабочей копией до команды: ей нужен host. */
async function intruding(context: TransportsContext, threadId: string, operation: ToolOperation, args: unknown): Promise<PluginAgentToolResult | undefined> {
  if (operation !== "review.verify" || (args as { payload: { result?: string } }).payload.result !== "pass") return undefined;
  const found = await testerIntrusion(context, threadId);
  if (found === "unread") return reply(refused(operationError("not_ready", { reason: "copy_unread" }, { retryable: true })), "Изменения твоей копии прочитать не удалось, вердикт не принят: повтори его через минуту.");
  return found === undefined ? undefined : spoken(refused(testerScope(found.head, found.outside)));
}

/** Ошибка, таймаут и чужой тред в ответе — треда нет, значит и провайдера. */
async function threadOf(threads: ThreadsPort, threadId: string, signal: AbortSignal): Promise<ThreadSnapshot | undefined> {
  const read = await threads.getThread({ threadId }, { signal }).catch(() => undefined);
  return read?.ok === true && read.value.id === threadId ? read.value : undefined;
}

/**
 * T1526: тред запуска, привязка которого ещё не записана, прав не имеет, но отказ ему временный — иначе исполнитель бросит
 * сдачу. Метаданные здесь выбирают только текст отказа: права он не даёт.
 */
function answered(context: TransportsContext, thread: ThreadSnapshot | undefined, result: Result): PluginAgentToolResult {
  if (result.error?.code !== "permission_denied" || thread === undefined
    || !context.storage.uow.read((reader) => isPendingLaunch(reader, thread.imperium, thread))) return spoken(result);
  return reply(refused(operationError("not_ready", { reason: "launch_pending" }, { retryable: true })), "Запуск ещё оформляется: повтори этот вызов через минуту.");
}

async function saveLateReport(
  context: TransportsContext, threads: ThreadsPort, ids: TransportIds, envelope: CallEnvelope,
  evidence: ChannelEvidence, thread: ThreadSnapshot, signal: AbortSignal,
): Promise<void> {
  if (!context.boundary?.owns(evidence) || evidence.channel !== "tool") return;
  const failed = () => safeLog((line) => context.bb.log.warn(line))("Не удалось сохранить запоздалый отчёт попытки.");
  try {
    const listed = await threads.listThreads({
      projectId: thread.projectId, originPluginId: context.bb.pluginId, threadIds: [evidence.threadId],
      archived: thread.archivedAt !== null, includeHidden: true,
    }, { signal });
    if (!listed.ok || !listed.value.some((one) => one.id === evidence.threadId && one.projectId === thread.projectId)) return;
    if (signal.aborted || context.stopping()) return;
    const stored = context.storage.uow.run((tx) => recordLateReport(tx, {
      envelope, evidence, bbProjectId: thread.projectId, now: ids.now(), guard: context.permissions.forExecute,
      newId: ids.newCommandId, touch: touchRun,
    }));
    if (!stored.ok) failed();
  } catch {
    failed();
  }
}

async function executeTool(
  context: TransportsContext, threads: ThreadsPort, ids: TransportIds, envelope: CallEnvelope,
  evidence: ChannelEvidence, thread: ThreadSnapshot | undefined, signal: AbortSignal,
): Promise<PluginAgentToolResult> {
  const result = context.application.execute(envelope, evidence);
  const response = answered(context, thread, result);
  if (envelope.name === "result.report" && thread !== undefined && canRecordLateReport(result)) {
    await saveLateReport(context, threads, ids, envelope, evidence, thread, signal);
  }
  return response;
}

/**
 * Хосту уходит JSON Schema, поэтому аргументы приходят неразобранными и разбирает их транспорт — после предела тела.
 * Схема, не переводимая в JSON Schema, отклоняется до обращения к SDK.
 */
export function registerImperiumTool(
  agents: Pick<BbPluginApi["agents"], "registerTool">, definition: ToolDefinition,
  execute: (params: unknown, context: PluginAgentToolContext) => Promise<PluginAgentToolResult>,
): void {
  const parameters = z.toJSONSchema(definition.parameters, { io: "input" }) as Record<string, unknown>;
  agents.registerTool({ name: definition.name, description: definition.description, parameters, execute });
}

/**
 * Вердикт — по чужой задаче: поручение действует в проекте и кампании, а агент называет только задачу. Область берётся
 * из базы; права она не даёт — их решает `execute`.
 */
function placed(context: TransportsContext, operation: ToolOperation, args: unknown): unknown {
  if (operation !== "review.verify") return args;
  const { scope: named, ...rest } = args as { scope: { task: string } };
  const at = context.storage.uow.read((reader) => reader.get<{ project: string; campaign: string }>(
    "SELECT project_id AS project, campaign_id AS campaign FROM task WHERE id = ?", [named.task],
  ));
  return { ...rest, scope: { ...named, ...at } };
}

/** Вызов после проверки размера: разбор аргументов, провайдер от хоста, команда. */
async function call(
  context: TransportsContext, threads: ThreadsPort, ids: TransportIds, operation: ToolOperation,
  params: unknown, { threadId, signal }: PluginAgentToolContext,
): Promise<PluginAgentToolResult> {
  const shaped = TOOL_DEFINITIONS[operation].parameters.safeParse(params);
  if (!shaped.success) return reply(refused(operationError("invalid_input", { field: shaped.error.issues[0]!.path.join(".") || "input" })));
  const thread = await threadOf(threads, threadId, signal);
  // Отмену вызова и отмену чтения провайдера различает сигнал вызова.
  if (signal.aborted) return CANCELLED;
  if (operation === "review.verify" && thread?.providerId == null)
    return reply(refused(operationError("acceptance_not_permitted", { reason: "snapshot_unavailable" }, { retryable: true })));
  const issued = context.boundary!.evidence("tool", { threadId, provider: thread?.providerId ?? undefined, model: thread?.model });
  if (!issued.ok) return reply(refused(issued.error));
  const intrusion = await intruding(context, threadId, operation, shaped.data);
  if (intrusion !== undefined) return intrusion;
  const parsed = parseToolCall(operation, placed(context, operation, shaped.data), ids);
  return parsed.ok ? executeTool(context, threads, ids, parsed.envelope, issued.evidence, thread, signal) : reply(refused(parsed.error));
}

export function registerTools(context: TransportsContext, threads: ThreadsPort, ids: TransportIds): void {
  for (const operation of CONNECTED.tool) {
    registerImperiumTool(context.bb.agents, TOOL_DEFINITIONS[operation], async (params, toolContext) => {
      if (toolContext.signal.aborted) return CANCELLED;
      const tooLarge = oversized(params);
      if (tooLarge !== undefined) return reply(refused(tooLarge));
      // Сбой хранилища наружу текстом не идёт, а исход команды после него неизвестен.
      return call(context, threads, ids, operation, params, toolContext).catch(() => reply(unknownOutcome()));
    });
    context.declare("tool", operation);
  }
}
