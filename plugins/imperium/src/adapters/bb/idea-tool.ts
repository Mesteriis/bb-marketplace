// К8 (T1575, «Бэклог»): инструмент агента `imperium_idea_add` — записать идею из обычного треда BB. Всё, что произошло
// от треда Империума (подтреды и ответвления, до корня), его не получает и позвать не может: иначе карточки наплодят
// идей. Тред и проект называет контекст вызова.
import type { PluginAgentConfigurationContext, PluginAgentToolContext, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { addChatIdea, IDEAS_PER_HOUR, type ChatIdeaDeps, type ChatIdeaRefusal } from "../../core/application/chat-idea.ts";
import { pipelineRunsPort } from "../../core/orchestration/pipeline/run-port.ts";
import { draftContract } from "../../core/planning/contract.ts";
import { addRequirement } from "../../core/planning/requirements.ts";
import type { ThreadsPort } from "../../core/ports/index.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { oversized } from "./panel.ts";
import { registerImperiumTool } from "./tools.ts";

export const IDEA_TOOL = "imperium_idea_add";

const PARAMETERS = z.strictObject({
  project: z.string().optional().describe("Проект Империума — только из треда без своего проекта"),
  title: z.string().describe("Короткое название"),
  text: z.string().describe("Суть идеи, хватит одной строки"),
});
// Описание уходит в каждый обычный тред — только две строки.
const DESCRIPTION = "Записать идею в Бэклог проекта Империума.\nЗови, только когда владелец просит записать идею или задачу на потом.";

/** Сколько тредов цепочки читать: длиннее — родство не проверено. */
const DEPTH = 32;

type Refusal = ChatIdeaRefusal | "executor" | "unverified" | "untraced" | "invalid_input" | "cancelled";

export const IDEA_REFUSALS: Readonly<Record<Refusal, string>> = {
  title_invalid: "Название идеи пустое или длиннее 200 знаков.",
  text_invalid: "Текст идеи пуст или длиннее 16 000 знаков.",
  project_unlinked: "Проект этого треда не связан с Империумом: идею записать некуда. Назови проект Империума в project или попроси владельца привязать проект.",
  project_foreign: "У этого треда свой проект: идея пишется только в него. Убери project.",
  project_unknown: "Проекта с таким именем в Империуме нет.",
  project_ambiguous: "В Империуме несколько проектов с таким именем: назови идентификатор проекта.",
  limit: `В этот проект за час уже записано ${IDEAS_PER_HOUR} идей из чата. Попробуй позже.`,
  no_pipeline: "В Империуме нет ни одного действующего конвейера: идею записать некуда.",
  not_allowed: "Для этого проекта запись идеи недоступна.",
  invalid_input: "Нужны название (title) и текст (text); project — по желанию.",
  cancelled: "Вызов отменён",
  executor: "Этот тред работает по карточке Империума: идеи из него не записываются.",
  unverified: "Не удалось проверить тред: идея не записана. Повтори вызов.",
  untraced: `Не удалось проверить, откуда этот тред: родитель удалён или не читается, либо цепочка длиннее ${DEPTH} тредов. Идея из него не записывается — запиши её из другого треда.`,
};

const said = (text: string, isError: boolean): PluginAgentToolResult => ({ content: [{ type: "text", text }], isError });
const refused = (reason: Refusal): PluginAgentToolResult => said(IDEA_REFUSALS[reason], true);

/** Пометка треда, произошедшего от треда Империума: ставится при выдаче инструментов, родство дальше читается по ней. */
const MARK = "imperium-thread:";
const present = (ids: readonly (string | null | undefined)[]): string[] => ids.filter((id): id is string => id !== null && id !== undefined);

/** Известен ли хоть один из тредов как работа Империума: по попытке исполнителя или по пометке родства. */
function worked(reader: SqlReader, nodeId: string, threads: readonly string[]): boolean {
  return reader.get(
    "SELECT 1 AS x FROM execution_attempt WHERE thread_node_id = ? AND thread_id IN (SELECT value FROM json_each(?))", [nodeId, JSON.stringify(threads)],
  ) !== undefined || reader.get(
    "SELECT 1 AS x FROM meta WHERE key IN (SELECT value FROM json_each(?))", [JSON.stringify(threads.map((id) => MARK + id))],
  ) !== undefined;
}

/**
 * Пометить тред. `configure` читает только ближайших предков, поэтому каждый производный тред помечается при старте своей
 * сессии — раньше, чем сможет завести свои подтреды.
 */
function mark(context: TransportsContext, threadId: string): void {
  const key = MARK + threadId;
  if (context.storage.uow.read((reader) => reader.get("SELECT 1 AS x FROM meta WHERE key = ?", [key])) !== undefined) return;
  const now = context.clock.now();
  context.storage.uow.run((tx) => void tx.run(
    "INSERT OR IGNORE INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, '1', ?, ?, 'imperium')", [key, now, now],
  ));
}

function offered(context: TransportsContext, { thread, origin, pluginMetadata }: PluginAgentConfigurationContext): boolean {
  const lineage = present([thread.id, thread.parentThreadId, thread.sourceThreadId]);
  const ours = origin.pluginId === context.bb.pluginId || pluginMetadata.imperium !== undefined
    || context.storage.uow.read((reader) => worked(reader, context.nodeId, lineage));
  if (ours) {
    mark(context, thread.id);
    return false;
  }
  return context.storage.uow.read((reader) => reader.get("SELECT 1 AS x FROM project_binding WHERE node_id = ? AND state = 'active'", [context.nodeId])) !== undefined;
}

/**
 * Выдаётся ли инструмент треду: обычный тред BB, и есть хоть один привязанный проект, куда писать. Сбой чтения или записи
 * пометки не должен отнять у треда прочие инструменты — идея просто не выдаётся.
 */
export function ideaOffered(context: TransportsContext, seen: PluginAgentConfigurationContext): boolean {
  try {
    return offered(context, seen);
  } catch {
    return false;
  }
}

// Источника ответвления в снимке порта нет (перечень полей закрыт ADR-0004 §2а.2) — читается здесь.
const Forked = z.object({ sourceThreadId: z.string().nullable().optional() });

/** Метаданные треда, его родитель и источник ответвления; `undefined` — прочитать тред нельзя. */
async function parentage(context: TransportsContext, threads: ThreadsPort, threadId: string, signal: AbortSignal) {
  try {
    const read = await threads.getThread({ threadId }, { signal });
    if (!read.ok || read.value.id !== threadId) return undefined;
    const { sourceThreadId } = Forked.parse(await context.bb.sdk.threads.get({ threadId, signal }));
    return { imperium: read.value.imperium, from: present([read.value.parentThreadId, sourceThreadId]) };
  } catch {
    return undefined;
  }
}

/**
 * Тот же вопрос при вызове, но по всей цепочке родителей и источников ответвления. `unverified` — не прочитан сам
 * зовущий тред, повтор поможет; `untraced` — не проверить предка, повтор не поможет.
 */
async function descent(
  context: TransportsContext, threads: ThreadsPort, threadId: string, signal: AbortSignal,
): Promise<"ordinary" | "executor" | "unverified" | "untraced"> {
  const chain = [threadId];
  for (let at = 0; at < chain.length; at += 1) {
    const id = chain[at]!;
    if (context.storage.uow.read((reader) => worked(reader, context.nodeId, [id]))) return "executor";
    if (at >= DEPTH) return "untraced";
    const found = await parentage(context, threads, id, signal);
    if (found === undefined) return at === 0 ? "unverified" : "untraced";
    if (found.imperium.state !== "absent") return "executor";
    chain.push(...found.from.filter((next) => !chain.includes(next)));
  }
  return "ordinary";
}

/** CLI и инструмент пишут одну и ту же идею; родство треда проверяется непосредственно перед записью. */
export async function saveIdea(
  context: TransportsContext, threads: ThreadsPort, newId: () => string, params: unknown,
  { threadId, projectId, signal }: { threadId?: string | undefined; projectId: string; signal: AbortSignal },
  allowsProject?: ChatIdeaDeps["allowsProject"],
) {
  const body = PARAMETERS.safeParse(params);
  if (!body.success) return { ok: false, reason: "invalid_input" } as const;
  const from = threadId === undefined ? "ordinary" : await descent(context, threads, threadId, signal);
  if (signal.aborted || context.stopping()) return { ok: false, reason: "cancelled" } as const;
  if (from !== "ordinary") return { ok: false, reason: from } as const;
  const done = context.storage.uow.run((tx) => addChatIdea(tx, {
    nodeId: context.nodeId, runs: pipelineRunsPort, contract: { draft: draftContract, addRequirement }, newId, ...(allowsProject ? { allowsProject } : {}),
  }, {
    ...body.data, bbProjectId: projectId, threadId, now: context.clock.now(),
  }));
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
}

/** Выдача решена при старте сессии; к моменту вызова родство проверяется заново. */
async function add(context: TransportsContext, threads: ThreadsPort, newId: () => string, params: unknown, toolContext: PluginAgentToolContext) {
  const idea = await saveIdea(context, threads, newId, params, toolContext);
  if (!idea.ok) return refused(idea.reason);
  return said(idea.existing
    ? `Такая идея уже есть в Бэклоге проекта «${idea.projectName}», номер ${idea.runId}: вторую не записываю.`
    : `Идея записана в Бэклог проекта «${idea.projectName}», номер ${idea.runId}. Отдать в работу, править и удалить её может только владелец на доске.`, false);
}

export function registerIdeaTool(context: TransportsContext, threads: ThreadsPort, newId: () => string): void {
  registerImperiumTool(context.bb.agents, { name: IDEA_TOOL, description: DESCRIPTION, parameters: PARAMETERS }, async (params, toolContext) => {
    const tooLarge = oversized(params);
    if (tooLarge !== undefined) return said(IDEA_REFUSALS.text_invalid, true);
    // Сбой хранилища наружу текстом не идёт. Записалась ли идея, неизвестно, но повтор второй не заведёт.
    return add(context, threads, newId, params, toolContext)
      .catch(() => said("Идея могла не записаться. Повторить тот же вызов безопасно: второй такой идеи не появится.", true));
  });
}
