// P3C-06: какие инструменты получает тред. Треду с действующей попыткой — те, чьё действие проверяющий разрешает ей сейчас:
// до слоёв профиля (P6A-12) не разрешено ничего. T1526: запущенной сессии инструменты не добавляются, а привязка пуска
// может быть ещё не записана — такой тред получает инструменты исполнителя, право при вызове решает `execute`.
import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { OPERATION_ACTIONS } from "../../core/application/ops/operation-actions.ts";
import type { PermissionAction } from "../../core/application/permissions/vocab.ts";
import { toolOperations } from "../../core/application/transports/exposure.ts";
import { CONNECTED } from "../../core/application/transports/connected.ts";
import { launchAttestedProviders } from "../../core/application/team/team-limits.ts";
import { allowsExecutor } from "../../core/domain/executor-providers.ts";
import { attemptOfBasis } from "../../core/application/subject.ts";
import type { CommandScope } from "../../core/application/envelope.ts";
import { subjectsOfAttempt, verdictSubjects } from "../../core/application/verdict-subjects.ts";
import { isPendingLaunch } from "../../core/orchestration/dispatch/start-reads.ts";
import { ideaTextOrigin } from "../../core/application/chat-idea.ts";
import { mainThreadMessage, mainThreadRules } from "../../core/orchestration/pipeline/main-thread.ts";
import { readRun, requiresProjectChoice } from "../../core/orchestration/pipeline/store.ts";
import { OFFLINE_RESEARCH } from "../../core/orchestration/pipeline/research.ts";
import { requestFile } from "../../core/ports/stage-brief.ts";
import { EXECUTOR_TOOLS } from "../../core/ports/executor-tools.ts";
import { ImperiumMetadataFromHostSchema } from "../../core/ports/threads.ts";
import type { PipelineRun } from "../../core/orchestration/pipeline/types.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { CHANGE_CLASSIFY_TOOL, changeClassificationOffered } from "./pipeline-change-tool.ts";
import { graphConfiguration, type CodeGraphToolSource } from "./code-graph-tool.ts";
import { ARCHITECTURE_TOOL, architectureOffered } from "./architecture-tool.ts";
import { IDEA_TOOL, ideaOffered } from "./idea-tool.ts";
import { liveOffered, type ReadLiveAttempt } from "./live-access.ts";
import { LIVE_TOOL } from "./live-contract.ts";
import type { TransportsContext } from "./imperium-start.ts";
import type { ToolOperation } from "./tools.ts";

const actionOf = (operation: ToolOperation): PermissionAction => OPERATION_ACTIONS[operation] ?? (operation as PermissionAction);

/**
 * Тред нашего незавершённого пуска: происхождение — этот плагин, метаданные называют запуск без привязки. Происхождение
 * защитой не служит: BB принимает заявленный `originPluginId` от вызывающего `POST /threads` (риск принят для первого
 * прогона). Сверх списка такой тред ничего не получает.
 */
function launching(context: TransportsContext, reader: SqlReader, { thread, project, provider, origin, pluginMetadata }: PluginAgentConfigurationContext): boolean {
  return origin.pluginId === context.bb.pluginId
    && allowsExecutor(provider.id, launchAttestedProviders(reader))
    && isPendingLaunch(reader, ImperiumMetadataFromHostSchema.parse({ pluginMetadata, providerId: provider.id }), { id: thread.id, projectId: project.id, providerId: provider.id });
}

/** Инструмент вердикта — только треду, чьему назначению поручена проверка (К5, T1575). */
const VERDICT: ToolOperation = "review.verify";

/** Тред незавершённого пуска: инструменты исполнителя, а вердикта — лишь с поручением проверки его назначения. */
function pendingTools(reader: SqlReader, { pluginMetadata, provider }: PluginAgentConfigurationContext): readonly ToolOperation[] {
  const metadata = ImperiumMetadataFromHostSchema.parse({ pluginMetadata, providerId: provider.id });
  const granted = metadata.state === "dispatch" && verdictSubjects(reader, metadata.value.assignmentId).length > 0;
  return CONNECTED.tool.filter((name) => name !== VERDICT || granted);
}

/** Действия инструментов этого треда. */
function allowedActions(context: TransportsContext, seen: PluginAgentConfigurationContext): PermissionAction[] {
  const issued = context.boundary!.evidence("tool", { threadId: seen.thread.id, provider: seen.provider.id });
  if (!issued.ok) return [];
  return context.storage.uow.read((reader) => {
    const established = context.boundary!.establish(reader, issued.evidence);
    if (!established.ok) return [];
    const { actor, basis } = established.subject;
    const attemptId = attemptOfBasis(basis);
    if (basis === undefined || attemptId === undefined) return launching(context, reader, seen) ? pendingTools(reader, seen).map(actionOf) : [];
    const now = context.clock.now();
    // То же основание, что у `execute`: слой роли строится по нему. Команды ещё нет, поэтому её идентификатор и хэш пусты.
    const facts = { commandId: "", requestHash: "", assurance: actor.assurance, basis, ownerProof: undefined };
    const decided = (name: ToolOperation, scope: CommandScope) =>
      context.permissions.forExecute({ action: actionOf(name), name, actor, scope, attemptId, now, reader, facts });
    // Проверяющий на модели автора инструмент видит: отказ разделения обязанностей ему называет вызов.
    const verdict = () => subjectsOfAttempt(reader, attemptId).some(({ taskId, projectId, campaignId }) => {
      const decision = decided(VERDICT, { task: taskId, project: projectId, campaign: campaignId });
      return decision.allowed || decision.code === "separation_violation";
    });
    return CONNECTED.tool.filter((name) => (name === VERDICT ? verdict() : decided(name, { task: basis.taskId }).allowed)).map(actionOf);
  });
}

/**
 * Правила главного треда заявки. Метаданные пишет кто угодно, поэтому из них берётся только идентификатор заявки, а в
 * инструкции идут значения из базы. Допуск инструмента проверяется по записанной привязке.
 */
function mainRules(context: TransportsContext, { pluginMetadata, provider, thread }: PluginAgentConfigurationContext,
  action: string | undefined): string | undefined {
  const metadata = ImperiumMetadataFromHostSchema.parse({ pluginMetadata, providerId: provider.id });
  if (metadata.state !== "main") return action;
  const run = context.storage.uow.read((reader) => readRun(reader, metadata.runId));
  if (run === undefined) return mainThreadRules(undefined);
  const origin = run.prompt === null ? context.storage.uow.read((reader) => ideaTextOrigin(reader, run.campaign_id)) : "owner";
  // Слова владельца — только записанному главному треду заявки; до записи его пуск ещё идёт.
  const own = run.main_thread === null || run.main_thread === thread.id;
  const words = own ? context.storage.uow.read((reader) => mainMessage(reader, run)) : undefined;
  const message = words === undefined ? undefined : cleanerOf(context.storage.uow)?.text(words) ?? words;
  const instructions = mainThreadRules({ branch: run.branch, file: requestFile(run.campaign_id), ...(action === undefined ? {} : { action }),
    ...(message === undefined ? {} : { message }) }, origin);
  const research = context.storage.uow.read((reader) => requiresProjectChoice(reader, run.campaign_id));
  return research ? `${instructions}\n${OFFLINE_RESEARCH}` : instructions;
}

function mainMessage(reader: SqlReader, run: PipelineRun): string {
  const row = reader.get<{ title: string; text: string }>("SELECT title, COALESCE(goal, '') AS text FROM campaign WHERE id = ?", [run.campaign_id]);
  return mainThreadMessage(row?.title ?? "", row?.text ?? "", run.prompt);
}

export function registerAgentConfiguration(context: TransportsContext,
  auxiliary: { idea: boolean; classify: boolean; architecture?: boolean; live?: ReadLiveAttempt | undefined; codeGraph?: CodeGraphToolSource; codeGraphReady?: () => boolean } = { idea: true, classify: true },
): void {
  context.bb.agents.configure((thread) => {
    const metadata = ImperiumMetadataFromHostSchema.parse({ pluginMetadata: thread.pluginMetadata, providerId: thread.provider.id });
    if (metadata.state === "trial") return { tools: [], skills: [] };
    const classify = auxiliary.classify && changeClassificationOffered(context, thread.thread.id);
    const action = classify
      ? `Используй ${CHANGE_CLASSIFY_TOOL} для сообщений владельца: вызови без полей, затем передай id и verdict. Вопрос о ходе — discussion, просьба изменить заявку — proposal, неоднозначное сообщение — unclear. Решение принимает владелец.`
      : undefined;
    const graphOffer = graphConfiguration(context, auxiliary.codeGraph, thread);
    const graph = auxiliary.codeGraphReady?.() === false ? undefined : graphOffer;
    const live = auxiliary.live ? liveOffered(context, auxiliary.live, thread) : undefined;
    const liveInstructions = live && `Для живой приёмки используй ${LIVE_TOOL} с head=${live.head}: запускай сервер только через start. После starting проверяй готовность действием wait, после ready используй act и заверши stop. Передавай {PORT} в команде, если в ней указан порт. Используй пробные данные. Боевые системы, внешние адреса, платежи и рассылки запрещены.`;
    const instructions = [mainRules(context, thread, action), graph?.instructions, liveInstructions].filter(Boolean).join("\n");
    return {
      tools: [
        ...toolOperations(allowedActions(context, thread)).map((name) => EXECUTOR_TOOLS[name as ToolOperation]),
        ...(auxiliary.idea && ideaOffered(context, thread) ? [IDEA_TOOL] : []),
        ...(classify ? [CHANGE_CLASSIFY_TOOL] : []),
        ...(graph ? [graph.tool] : []),
        ...(auxiliary.architecture && architectureOffered(context, thread) ? [ARCHITECTURE_TOOL] : []),
        ...(live ? [LIVE_TOOL] : []),
      ],
      skills: [],
      ...(instructions ? { instructions } : {}),
    };
  });
}
