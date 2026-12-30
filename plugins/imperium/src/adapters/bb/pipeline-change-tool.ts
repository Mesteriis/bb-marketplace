import { z } from "zod";
import { classifyThreadChange, readPipelineChanges } from "../../core/storage/pipeline-changes.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { oversized } from "./panel.ts";
import { startChangeIntake } from "./pipeline-change-intake.ts";
import { registerImperiumTool } from "./tools.ts";

export const CHANGE_CLASSIFY_TOOL = "imperium_change_classify";
const PARAMETERS = z.strictObject({
  id: z.string().min(1).optional(), verdict: z.enum(["discussion", "proposal", "unclear"]).optional(),
});

function mainRun(reader: SqlReader, threadId: string): string | undefined {
  return reader.get<{ id: string }>(`SELECT r.campaign_id AS id FROM pipeline_run r JOIN campaign c ON c.id=r.campaign_id
    WHERE r.main_thread=? AND r.state IN ('running','paused','waiting_owner') AND c.state='active'`, [threadId])?.id;
}

export const changeClassificationOffered = (context: TransportsContext, threadId: string): boolean =>
  context.storage.uow.read(reader => mainRun(reader, threadId)) !== undefined;

function pending(reader: SqlReader, runId: string, threadId: string, nodeId: string) {
  return readPipelineChanges(reader, runId).filter(({ state, impact }) => state === "received" && impact.classification === "pending"
    && impact.source.kind === "thread" && impact.source.threadId === threadId && impact.source.nodeId === nodeId);
}

const say = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], isError });

async function classify(context: TransportsContext, threadId: string, signal: AbortSignal, input: unknown) {
  const { uow } = context.storage;
  const body = PARAMETERS.safeParse(input).data;
  if (!body || (body.id === undefined) !== (body.verdict === undefined)) return say("Передай оба поля id и verdict либо ни одного.", true);
  const runId = uow.read(reader => mainRun(reader, threadId));
  if (!runId || context.stopping() || signal.aborted) return say("Инструмент доступен действующему главному треду заявки.", true);
  const { nodeId, clock, bb } = context;
  await startChangeIntake({ uow, nodeId, now: clock.now, signal, list: args => bb.sdk.threads.events.list(args) })(runId);
  if (context.stopping() || signal.aborted) return say("Вызов отменён.", true);
  const { id, verdict } = body;
  const saved = uow.run(tx => {
    if (mainRun(tx, threadId) !== runId) return undefined;
    const rows = pending(tx, runId, threadId, nodeId);
    if (!id || !verdict) return rows.slice(0, 10).map(row => ({ id: row.id, text: row.impact.text.slice(0, 4000) }));
    return rows.some(row => row.id === id) && classifyThreadChange(tx, runId, threadId, id, verdict, clock.now());
  });
  if (!saved.ok) return say("Не удалось прочитать или записать классификацию.", true);
  if (Array.isArray(saved.value)) return say(JSON.stringify(saved.value));
  if (!saved.value) return say("Сообщение уже разобрано, недоступно или относится к другой заявке.", true);
  context.wake();
  return say("Классификация записана.");
}

export function registerChangeClassifyTool(context: TransportsContext): void {
  registerImperiumTool(context.bb.agents, {
    name: CHANGE_CLASSIFY_TOOL, parameters: PARAMETERS,
    description: "Классифицирует сохранённые сообщения владельца в главном треде. Вызов без полей возвращает список, id и verdict отмечают одно сообщение.",
  }, async (params, { threadId, signal }) => {
    if (oversized(params)) return say("Слишком большой запрос.", true);
    return classify(context, threadId, signal, params).catch(() => say("Не удалось обработать сообщение.", true));
  });
}
